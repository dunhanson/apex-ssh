import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC, type HostConfig } from '@shared/types'

const mocks = vi.hoisted(() => ({
  state: new Map<string, unknown>(),
  listHosts: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))

vi.mock('electron-store', () => ({
  default: class {
    get(key: string, fallback?: unknown) { return mocks.state.get(key) ?? fallback }
    set(key: string, value: unknown) { mocks.state.set(key, value) }
    get store() { return Object.fromEntries(mocks.state) }
    set store(value: Record<string, unknown>) {
      mocks.state.clear()
      for (const [key, entry] of Object.entries(value)) mocks.state.set(key, entry)
    }
  }
}))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  clipboard: {},
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'mock',
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString('utf8')
  }
}))
vi.mock('./hosts', () => ({ listHosts: mocks.listHosts }))
vi.mock('./credentials', () => ({}))

import { registerCloudSyncIpc, syncNow } from './cloud-sync'
import { GitHubSyncRepository } from './github-sync'
import { decryptSyncRecord } from './sync-record-crypto'

// cloud-sync 懒加载 pg 使用 CommonJS，直接拦截同一模块的客户端原型，避免外部连接。
const { Client } = createRequire(import.meta.url)('pg') as typeof import('pg')
const syncKey = 'isolated-sync-test-key'
let directory: string
let uploads: Array<{ id: string; kind: 'host' | 'key'; envelope: unknown }>

describe('云同步本地路径私钥', () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'apex-sync-test-'))
    uploads = []
    mocks.state.clear()
    mocks.state.set('enabled', true)
    mocks.state.set('shadow', {})
    mocks.state.set('connection', {
      host: 'unused.invalid', port: 5432, user: 'test', database: 'test',
      passwordBlob: Buffer.from('isolated-password').toString('base64')
    })
    mocks.state.set('syncKeyBlob', Buffer.from(syncKey).toString('base64'))
    vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined as never)
    vi.spyOn(Client.prototype, 'end').mockResolvedValue(undefined as never)
    vi.spyOn(Client.prototype, 'query').mockImplementation((async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('SELECT value')) return { rows: [{ value: '1' }] }
      if (sql.includes('INSERT INTO apex_sync_records') && values) {
        uploads.push({ id: values[0] as string, kind: values[1] as 'host' | 'key', envelope: JSON.parse(values[2] as string) })
      }
      return { rows: [] }
    }) as never)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(directory, { recursive: true, force: true })
  })

  it.each([true, false])('私钥文件可读=%s 时保持凭证与主机引用一致', async (readable) => {
    const privateKeyPath = join(directory, 'private-key')
    const privateKey = 'isolated-test-private-key'
    if (readable) writeFileSync(privateKeyPath, privateKey)
    const host: HostConfig = {
      id: 'legacy', label: '本地路径私钥', host: 'test.invalid', port: 22, username: 'test',
      auth: { type: 'key', privateKeyPath, passphrase: 'isolated-passphrase' }
    }
    mocks.listHosts.mockReturnValue([host])
    await expect(syncNow()).resolves.toBeNull()
    const decoded = await Promise.all(uploads.map(async (entry) => ({
      ...entry, payload: await decryptSyncRecord(entry.id, entry.kind, entry.envelope, syncKey)
    })))
    const uploadedHost = decoded.find((entry) => entry.kind === 'host')?.payload.data as HostConfig
    expect(uploadedHost.auth).toEqual(readable ? { type: 'key', keyId: 'direct-legacy' } : { type: 'key' })
    expect(decoded.filter((entry) => entry.kind === 'key')).toHaveLength(readable ? 1 : 0)
    if (readable) {
      expect(decoded.find((entry) => entry.kind === 'key')?.payload.data).toMatchObject({
        id: 'direct-legacy', privateKey, passphrase: 'isolated-passphrase'
      })
      expect(JSON.stringify(uploads)).not.toContain(privateKey)
    }
    expect(host.auth).toEqual({ type: 'key', privateKeyPath, passphrase: 'isolated-passphrase' })
  })
})


describe('同步连接配置', () => {
  const stored = { host: 'previous.invalid', port: 5432, user: 'test', database: 'test', passwordBlob: 'cHJldmlvdXM=' }
  const target = { host: 'next.invalid', port: 5432, user: 'test', database: 'test' }
  const call = (channel: string, ...args: unknown[]) => mocks.handlers.get(channel)!(null, ...args)

  beforeEach(() => {
    mocks.state.clear()
    mocks.state.set('connection', stored)
    mocks.state.set('enabled', false)
    mocks.state.set('syncKeyBlob', 'keep-key')
    mocks.state.set('lastSyncAt', 100)
    registerCloudSyncIpc()
  })

  afterEach(() => vi.restoreAllMocks())

  it('测试失败保留原配置，测试成功后才更新连接', async () => {
    vi.spyOn(Client.prototype, 'connect').mockRejectedValueOnce(new Error('测试连接失败')).mockResolvedValue(undefined as never)
    vi.spyOn(Client.prototype, 'end').mockResolvedValue(undefined as never)
    vi.spyOn(Client.prototype, 'query').mockImplementation((async (sql: string) => ({ rows: sql.startsWith('SELECT value') ? [{ value: '1' }] : [] })) as never)
    await expect(call(IPC.CloudSyncTestConnection, { ...target, password: 'new' })).resolves.toBe('测试连接失败')
    expect(mocks.state.get('connection')).toEqual(stored)
    await expect(call(IPC.CloudSyncTestConnection, { ...target, password: 'new' })).resolves.toBeNull()
    expect(call(IPC.CloudSyncGetConnection, 'postgresql')).toEqual(target)
    expect(mocks.state.get('lastSyncAt')).toBeUndefined()
    expect(mocks.state.get('enabled')).toBe(false)
    expect(mocks.state.get('syncKeyBlob')).toBe('keep-key')
  })

  it('同步开启时拒绝更换目标，换目标时不沿用旧密码', async () => {
    const connect = vi.spyOn(Client.prototype, 'connect')
    mocks.state.set('enabled', true)
    await expect(call(IPC.CloudSyncTestConnection, { ...target, password: 'new' })).resolves.toContain('先关闭同步')
    mocks.state.set('enabled', false)
    await expect(call(IPC.CloudSyncTestConnection, target)).resolves.toContain('填写数据库密码')
    expect(connect).not.toHaveBeenCalled()
  })

  it('清除所选数据库连接，保留密钥及其他后端', () => {
    mocks.state.set('enabled', true)
    const mysql = { connection: { ...stored, port: 3306 }, enabled: false, shadow: {}, syncKeyBlob: 'mysql-key' }
    mocks.state.set('mysql', mysql)
    expect(call(IPC.CloudSyncClearConnection, 'postgresql')).toBeNull()
    expect(call(IPC.CloudSyncGetConnection, 'postgresql')).toBeNull()
    expect(mocks.state.get('enabled')).toBe(false)
    expect(mocks.state.get('syncKeyBlob')).toBe('keep-key')
    expect(mocks.state.get('mysql')).toEqual(mysql)
    expect(call(IPC.CloudSyncClearConnection, 'mysql')).toBeNull()
    expect(mocks.state.get('mysql')).toEqual({ enabled: false, shadow: {}, syncKeyBlob: 'mysql-key' })
  })

  it('清除 GitHub 连接时保留同步密钥及其他后端，无需远端请求', async () => {
    const inspect = vi.spyOn(GitHubSyncRepository.prototype, 'inspect')
    const write = vi.spyOn(GitHubSyncRepository.prototype, 'write')
    mocks.state.set('activeBackend', 'github')
    mocks.state.set('github', {
      enabled: true, connection: { owner: 'owner', repository: 'repo', tokenBlob: 'sealed' },
      syncKeyBlob: 'github-key', shadow: {}, lastSyncAt: 100
    })
    await expect(call(IPC.GitHubSyncAction, { action: 'clear-connection' })).resolves.toMatchObject({
      view: { connection: null, state: { configured: false, enabled: false, hasKey: true } }
    })
    expect(mocks.state.get('github')).toEqual({ enabled: false, shadow: {}, syncKeyBlob: 'github-key' })
    expect(mocks.state.get('connection')).toEqual(stored)
    expect(inspect).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })
})
