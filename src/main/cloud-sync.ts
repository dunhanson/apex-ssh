import Store from 'electron-store'
import { BrowserWindow, clipboard, ipcMain, safeStorage } from 'electron'
import { scryptSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type {
  CloudSyncConnectionInput,
  CloudSyncConnectionView,
  CloudSyncErrorCode,
  CloudSyncGenerateKeyResult,
  CloudSyncResult,
  CloudSyncState,
  HostConfig,
  CloudSyncBackend,
  CloudSyncDatabaseType,
  GitHubSyncAction,
  GitHubSyncResponse,
  GitHubSyncView
} from '@shared/types'
import { IPC } from '@shared/types'
import type {
  CompleteKeyCredential,
  CompletePasswordCredential
} from './encrypted-backup'
import {
  SYNC_KEY_ERROR,
  SYNC_RECORD_VERSION,
  decryptSyncRecord,
  encryptSyncRecord,
  generateSyncKey,
  type SyncRecordEnvelope,
  type SyncRecordKind
} from './sync-record-crypto'
import {
  markDeleted,
  countSyncedHosts,
  markPulled,
  markPushed,
  planMerge,
  type LocalSyncEntry,
  type RemoteSyncEntry,
  type ShadowState
} from './cloud-sync-merge'
import {
  deleteKeyForSync,
  deletePasswordForSync,
  exportKeyCredential,
  exportPasswordCredential,
  upsertKeyForSync,
  upsertPasswordForSync
} from './credentials'
import { GitHubSyncError, GitHubSyncRepository, gitHubKeyCheckId, type GitHubSyncConnection } from './github-sync'
import { parseTunnelRules } from '@shared/tunnel-rules'
import { parseJumpHosts } from '@shared/jump-path'
import { deleteHostForSync, listHosts, upsertHostForSync } from './hosts'

/**
 * 云同步服务，支持直接连接用户配置的数据库。
 *
 * - 平台不持有任何数据：数据库连接参数由用户填写，云端只存端到端加密后的密文。
 * - 同步密钥（24 位随机）与数据库密码经 safeStorage 加密持久化，明文只在主进程
 *   内存中短暂存在，IPC 永不返回密钥、数据库密码或解密载荷。
 * - 冲突按记录“后写胜出”；合并决策在 cloud-sync-merge.ts（纯函数），
 *   记录加解密在 sync-record-crypto.ts，本文件只做连接、IO、状态广播与 IPC。
 * - 数据库驱动按需加载，未配置云同步时不产生任何网络请求。
 */

const SYNC_FORMAT_VERSION = String(SYNC_RECORD_VERSION)
const CONNECT_TIMEOUT_MS = 10_000
const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000
const LOCAL_CHANGE_DEBOUNCE_MS = 5 * 1000
const STARTUP_SYNC_DELAY_MS = 5 * 1000

interface StoredConnection {
  host: string
  port: number
  database: string
  user: string
  /** safeStorage 密文 base64 */
  passwordBlob: string
}

interface GitHubSyncPersistent {
  connection?: GitHubSyncConnection & { tokenBlob: string }
  syncKeyBlob?: string
  enabled: boolean
  shadow: ShadowState
  lastSyncAt?: number
  lastResult?: CloudSyncResult
  commitSha?: string
  rotationKeyBlob?: string
}

interface DatabaseSyncPersistent {
  connection?: StoredConnection
  /** 同步密钥的 safeStorage 密文 base64 */
  syncKeyBlob?: string
  enabled: boolean
  shadow: ShadowState
  lastSyncAt?: number
  lastResult?: CloudSyncResult
}

interface CloudSyncPersistent extends DatabaseSyncPersistent {
  activeBackend?: CloudSyncBackend
  activeDatabase?: CloudSyncDatabaseType
  github?: GitHubSyncPersistent
  mysql?: DatabaseSyncPersistent
}

const store = new Store<CloudSyncPersistent>({
  // conf 无法从 CJS 主进程推断包名，需显式指定；electron-store v11 类型定义未暴露该字段，运行时有效
  // @ts-expect-error projectName 在 conf v15 运行时有效
  projectName: 'apex-ssh',
  name: 'apex-cloud-sync',
  defaults: { enabled: false, shadow: {} }
})

interface SyncDatabaseClient {
  type: CloudSyncDatabaseType
  query(sql: string, parameters?: (string | number | boolean | Date)[]): Promise<{ rows: Record<string, unknown>[] }>
  end(): Promise<void>
}

let syncing = false
const databaseErrors: Partial<Record<CloudSyncDatabaseType, { code: CloudSyncErrorCode; message: string }>> = {}
let debounceTimer: NodeJS.Timeout | null = null
const pendingDatabaseKeys: Partial<Record<CloudSyncDatabaseType, string>> = {}

function databaseType(value: unknown): CloudSyncDatabaseType {
  return value === 'mysql' ? 'mysql' : 'postgresql'
}

function activeDatabase(): CloudSyncDatabaseType {
  return databaseType(store.get('activeDatabase'))
}

function persisted(type = activeDatabase()): DatabaseSyncPersistent {
  if (type === 'mysql') return store.get('mysql') ?? { enabled: false, shadow: {} }
  return {
    enabled: store.get('enabled', false),
    shadow: store.get('shadow', {}),
    connection: store.get('connection'),
    syncKeyBlob: store.get('syncKeyBlob'),
    lastSyncAt: store.get('lastSyncAt'),
    lastResult: store.get('lastResult')
  }
}

function saveDatabase(type: CloudSyncDatabaseType, changes: Partial<DatabaseSyncPersistent>): void {
  if (type === 'mysql') store.set('mysql', { ...persisted(type), ...changes })
  else for (const [key, value] of Object.entries(changes)) store.set(key, value)
}

function isActiveDatabase(type: CloudSyncDatabaseType): boolean {
  return activeBackend() === 'database' && activeDatabase() === type
}

function gitHubState(): GitHubSyncPersistent {
  return store.get('github') ?? { enabled: false, shadow: {} }
}

function activeBackend(): CloudSyncBackend | null {
  return store.get('activeBackend') ?? (persisted().connection ? 'database' : null)
}

let githubError: string | undefined
let githubBusy = false
let databaseBusy = false
let githubNeedsKey: boolean | null = null
let githubGeneratedKey: string | null = null
let githubSyncing = false

function githubView(): GitHubSyncView {
  const state = gitHubState()
  return {
    active: activeBackend(),
    activeDatabase: activeDatabase(),
    connection: state.connection ? { owner: state.connection.owner, repository: state.connection.repository } : null,
    needsKey: githubNeedsKey,
    state: {
      configured: !!state.connection,
      enabled: state.enabled && activeBackend() === 'github',
      hasKey: !!state.syncKeyBlob,
      syncing: githubSyncing,
      syncedHostCount: countSyncedHosts(state.shadow),
      lastSyncAt: state.lastSyncAt,
      lastResult: state.lastResult,
      message: githubError
    }
  }
}

function githubRepository(state = gitHubState()): GitHubSyncRepository {
  const token = decryptBlob(state.connection?.tokenBlob)
  if (!token || !state.connection) throw new GitHubSyncError('请先填写仓库和访问令牌并测试连接。')
  return new GitHubSyncRepository(state.connection, token)
}

function sealSecret(secret: string): string {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new GitHubSyncError('系统密钥库不可用，无法保存同步凭证。')
  }
  return safeStorage.encryptString(secret).toString('base64')
}

function githubMessage(error: unknown): string {
  return error instanceof GitHubSyncError ? error.message : 'GitHub 同步失败，请重试。'
}

function decryptBlob(blob: string | undefined): string | null {
  if (!blob) return null
  try {
    return safeStorage.decryptString(Buffer.from(blob, 'base64'))
  } catch {
    return null
  }
}

function currentState(type = activeDatabase()): CloudSyncState {
  const state = persisted(type)
  const lastError = databaseErrors[type]
  return {
    configured: !!state.connection,
    enabled: state.enabled && isActiveDatabase(type),
    hasKey: !!state.syncKeyBlob,
    syncing: syncing && isActiveDatabase(type),
    syncedHostCount: countSyncedHosts(state.shadow),
    ...(state.lastSyncAt ? { lastSyncAt: state.lastSyncAt } : {}),
    ...(state.lastResult ? { lastResult: state.lastResult } : {}),
    ...(lastError ? { errorCode: lastError.code, message: lastError.message } : {})
  }
}

function broadcastState(): void {
  const snapshot = currentState()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) {
      win.webContents.send(IPC.CloudSyncStateChanged, snapshot)
    }
  }
}

/** 拉取应用了本地变更后广播，渲染端重新加载主机与凭证列表 */
function broadcastApplied(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send(IPC.CloudSyncApplied)
  }
}

function normalizeConnectionInput(
  input: CloudSyncConnectionInput
): Omit<StoredConnection, 'passwordBlob'> | string {
  const host = typeof input.host === 'string' ? input.host.trim() : ''
  const database = typeof input.database === 'string' ? input.database.trim() : ''
  const user = typeof input.user === 'string' ? input.user.trim() : ''
  const port = input.port
  if (!host || host.length > 255) return '数据库主机无效'
  if (!database || database.length > 128) return '数据库名无效'
  if (!user || user.length > 128) return '数据库用户名无效'
  if (!Number.isInteger(port) || port < 1 || port > 65535) return '数据库端口无效'
  return { host, port, database, user }
}

async function connectWith(
  connection: Omit<StoredConnection, 'passwordBlob'> & { type?: CloudSyncDatabaseType },
  password: string
): Promise<SyncDatabaseClient> {
  const { type = 'postgresql', host, port, database, user } = connection
  const options = { host, port, database, user }
  if (type === 'mysql') {
    const { createConnection } = await import('mysql2/promise')
    const client = await createConnection({
      ...options, password, timezone: 'Z', connectTimeout: CONNECT_TIMEOUT_MS,
      ssl: { rejectUnauthorized: true, verifyIdentity: true }
    })
    return {
      type,
      async query(sql, parameters = []) {
        const [rows] = await client.execute({ sql, timeout: 30_000 }, parameters)
        return { rows: Array.isArray(rows) ? rows as Record<string, unknown>[] : [] }
      },
      end: () => client.end()
    }
  }
  const { Client } = await import('pg')
  const client = new Client({
    ...options,
    password,
    // 与 Supabase Shared Pooler 的默认直连方式保持一致，不启用 PostgreSQL TLS。
    ssl: false,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: 30_000
  })
  await client.connect()
  return {
    type,
    query: (sql, parameters) => client.query(sql, parameters),
    end: () => client.end()
  }
}

/** 初始化表结构并校验格式版本；更高版本拒绝同步并提示升级 */
async function ensureSchema(client: SyncDatabaseClient): Promise<void> {
  if (client.type === 'mysql') {
    await client.query(`
      CREATE TABLE IF NOT EXISTS apex_sync_records (
        record_id VARCHAR(256) COLLATE utf8mb4_bin PRIMARY KEY,
        kind VARCHAR(32) NOT NULL,
        envelope JSON NOT NULL,
        updated_at DATETIME(3) NOT NULL,
        deleted BOOLEAN NOT NULL DEFAULT FALSE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `)
    await client.query(`
      CREATE TABLE IF NOT EXISTS apex_sync_meta (
        \`key\` VARCHAR(64) COLLATE utf8mb4_bin PRIMARY KEY,
        value VARCHAR(64) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `)
    await client.query(
      'INSERT INTO apex_sync_meta (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = apex_sync_meta.value',
      ['format_version', SYNC_FORMAT_VERSION]
    )
  } else {
    await client.query(`
      CREATE TABLE IF NOT EXISTS apex_sync_records (
        record_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        envelope JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        deleted BOOLEAN NOT NULL DEFAULT FALSE
      )
    `)
    await client.query(`
      CREATE TABLE IF NOT EXISTS apex_sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `)
    await client.query(
      'INSERT INTO apex_sync_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING',
      ['format_version', SYNC_FORMAT_VERSION]
    )
  }
  const keyColumn = client.type === 'mysql' ? '`key`' : 'key'
  const result = await client.query(`SELECT value FROM apex_sync_meta WHERE ${keyColumn} = 'format_version'`)
  const version = result.rows[0]?.value
  if (version !== SYNC_FORMAT_VERSION) {
    throw new CloudSyncError('format', '云端同步数据由更新版本的应用写入，请升级后再同步')
  }
}

class CloudSyncError extends Error {
  constructor(
    readonly code: CloudSyncErrorCode,
    message: string
  ) {
    super(message)
  }
}

function classifyError(error: unknown): CloudSyncError {
  if (error instanceof CloudSyncError) return error
  const message = error instanceof Error ? error.message : String(error)
  if (message === SYNC_KEY_ERROR) return new CloudSyncError('key', SYNC_KEY_ERROR)
  return new CloudSyncError('connection', message)
}

function hostName(host: HostConfig): string {
  return host.label.trim() || `${host.username}@${host.host}`
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(source)
        .sort()
        .map((key) => [key, sortValue(source[key])])
    )
  }
  return value
}

/** 使用同步密钥和高成本 KDF 生成规范化业务数据摘要，作为本地变更检测的依据。 */
function hashRecordData(data: unknown, syncKey: string): string {
  return scryptSync(JSON.stringify(sortValue(data)), syncKey, 32, {
    N: 16_384,
    r: 8,
    p: 1
  }).toString('hex')
}

interface CollectedRecord {
  recordId: string
  kind: SyncRecordKind
  hash: string
  data: unknown
}

/**
 * 收集本地记录：主机 + 被引用的密码 / 密钥凭证。
 * 直填密码与本地路径私钥按确定性 ID（direct-<hostId>）迁移为载荷内凭证引用，
 * 与加密完整备份语义一致；createdAt 固定为 0 保证散列稳定。
 */
function collectLocalRecords(syncKey: string): Map<string, CollectedRecord> {
  const records = new Map<string, CollectedRecord>()
  const collect = (recordId: string, kind: SyncRecordKind, data: unknown): void => {
    if (records.has(recordId)) return
    records.set(recordId, { recordId, kind, hash: hashRecordData(data, syncKey), data })
  }

  for (const host of listHosts()) {
    let payloadHost: HostConfig
    if (host.auth.type === 'password') {
      if (host.auth.passwordId) {
        const credential = exportPasswordCredential(host.auth.passwordId)
        if (credential) {
          collect(`password:${credential.id}`, 'password', credential)
          payloadHost = { ...host, auth: { type: 'password', passwordId: credential.id } }
        } else {
          payloadHost = { ...host, auth: { type: 'password' } }
        }
      } else if (host.auth.password !== undefined) {
        const directId = `direct-${host.id}`
        collect(`password:${directId}`, 'password', {
          id: directId,
          label: hostName(host),
          password: host.auth.password,
          createdAt: 0
        } satisfies CompletePasswordCredential)
        payloadHost = { ...host, auth: { type: 'password', passwordId: directId } }
      } else {
        payloadHost = { ...host, auth: { type: 'password' } }
      }
    } else {
      if (host.auth.keyId) {
        const credential = exportKeyCredential(host.auth.keyId, host.auth.passphrase)
        if (credential) {
          collect(`key:${credential.id}`, 'key', credential)
          payloadHost = { ...host, auth: { type: 'key', keyId: credential.id } }
        } else {
          payloadHost = { ...host, auth: { type: 'key' } }
        }
      } else if (host.auth.privateKeyPath) {
        let privateKey: string | null = null
        try {
          privateKey = readFileSync(host.auth.privateKeyPath, 'utf8')
        } catch {
          privateKey = null
        }
        if (privateKey !== null) {
          const directId = `direct-${host.id}`
          collect(`key:${directId}`, 'key', {
            id: directId,
            name: hostName(host),
            privateKey,
            ...(host.auth.passphrase ? { passphrase: host.auth.passphrase } : {}),
            createdAt: 0
          } satisfies CompleteKeyCredential)
          payloadHost = { ...host, auth: { type: 'key', keyId: directId } }
        } else {
          payloadHost = { ...host, auth: { type: 'key' } }
        }
      } else {
        payloadHost = { ...host, auth: { type: 'key' } }
      }
    }
    for (const jump of host.jumps ?? []) {
      if (jump.type !== 'direct') continue
      if (jump.auth.type === 'password' && jump.auth.passwordId) {
        const credential = exportPasswordCredential(jump.auth.passwordId)
        if (credential) collect(`password:${credential.id}`, 'password', credential)
      }
      if (jump.auth.type === 'key') {
        const credential = exportKeyCredential(jump.auth.keyId)
        if (credential) collect(`key:${credential.id}`, 'key', credential)
      }
    }
    collect(`host:${host.id}`, 'host', payloadHost)
  }
  return records
}

function asString(value: unknown, max = 1024 * 1024): string | null {
  return typeof value === 'string' && value.length <= max ? value : null
}

/** 校验拉取的主机记录形状；无效返回 null（计入 skipped） */
function asSyncHost(value: unknown): HostConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const id = asString(raw.id, 128)
  const label = asString(raw.label, 1024)
  const host = asString(raw.host, 1024)
  const username = asString(raw.username, 1024)
  if (!id || label === null || !host || !username) return null
  if (!Number.isInteger(raw.port) || (raw.port as number) < 1 || (raw.port as number) > 65535) {
    return null
  }
  const auth = raw.auth
  if (!auth || typeof auth !== 'object') return null
  const authRaw = auth as Record<string, unknown>
  let tunnels: HostConfig['tunnels']
  let jumps: HostConfig['jumps']
  try {
    jumps = parseJumpHosts(raw.jumps)
    tunnels = parseTunnelRules(raw.tunnels)
  } catch {
    return null
  }
  const base = {
    id,
    label,
    ...(typeof raw.description === 'string' && raw.description
      ? { description: asString(raw.description, 4096) ?? '' }
      : {}),
    host,
    port: raw.port as number,
    ...(jumps ? { jumps } : {}),
    ...(tunnels ? { tunnels } : {}),
    username,
    ...(typeof raw.group === 'string' && raw.group ? { group: raw.group.slice(0, 1024) } : {})
  }
  if (authRaw.type === 'password') {
    return {
      ...base,
      auth: {
        type: 'password',
        ...(typeof authRaw.passwordId === 'string' && authRaw.passwordId
          ? { passwordId: authRaw.passwordId.slice(0, 128) }
          : {})
      }
    }
  }
  if (authRaw.type === 'key') {
    return {
      ...base,
      auth: {
        type: 'key',
        ...(typeof authRaw.keyId === 'string' && authRaw.keyId
          ? { keyId: authRaw.keyId.slice(0, 128) }
          : {})
      }
    }
  }
  return null
}

function asSyncPassword(value: unknown): CompletePasswordCredential | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const id = asString(raw.id, 128)
  const label = asString(raw.label, 1024)
  const password = asString(raw.password)
  if (!id || label === null || password === null) return null
  return {
    id,
    label,
    password,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0
  }
}

function asSyncKey(value: unknown): CompleteKeyCredential | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const id = asString(raw.id, 128)
  const name = asString(raw.name, 1024)
  const privateKey = asString(raw.privateKey, 4 * 1024 * 1024)
  if (!id || !name || !privateKey) return null
  return {
    id,
    name,
    privateKey,
    ...(typeof raw.passphrase === 'string' && raw.passphrase
      ? { passphrase: raw.passphrase }
      : {}),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0
  }
}

interface RemoteRow {
  recordId: string
  kind: SyncRecordKind
  updatedAt: number
  deleted: boolean
  envelope: unknown
}

const VALID_KINDS = new Set<SyncRecordKind>(['host', 'password', 'key'])

async function fetchRemoteRows(client: SyncDatabaseClient): Promise<Map<string, RemoteRow>> {
  const result = await client.query(
    'SELECT record_id, kind, envelope, updated_at, deleted FROM apex_sync_records'
  )
  const rows = new Map<string, RemoteRow>()
  for (const row of result.rows as Array<Record<string, unknown>>) {
    const recordId = asString(row.record_id, 256)
    const kind = asString(row.kind, 32) as SyncRecordKind | null
    const updatedAt = new Date(row.updated_at as string).getTime()
    if (!recordId || !kind || !VALID_KINDS.has(kind) || !Number.isFinite(updatedAt)) continue
    rows.set(recordId, {
      recordId,
      kind,
      updatedAt,
      deleted: row.deleted === true || row.deleted === 1,
      envelope: row.envelope
    })
  }
  return rows
}

async function upsertRemoteRecord(
  client: SyncDatabaseClient,
  recordId: string,
  kind: SyncRecordKind,
  envelope: SyncRecordEnvelope,
  updatedAt: number,
  deleted: boolean
): Promise<void> {
  // 服务端后写胜出护栏：远端已有更新记录时本次写入被忽略
  const values = [recordId, kind, JSON.stringify(envelope), new Date(updatedAt), deleted]
  if (client.type === 'mysql') {
    // MySQL 按顺序应用赋值，最后更新用于比较的时间戳。
    await client.query(
      `INSERT INTO apex_sync_records (record_id, kind, envelope, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?) AS incoming
       ON DUPLICATE KEY UPDATE
         envelope = IF(apex_sync_records.updated_at < incoming.updated_at, incoming.envelope, apex_sync_records.envelope),
         deleted = IF(apex_sync_records.updated_at < incoming.updated_at, incoming.deleted, apex_sync_records.deleted),
         updated_at = GREATEST(apex_sync_records.updated_at, incoming.updated_at)`,
      values
    )
    return
  }
  await client.query(
    `INSERT INTO apex_sync_records (record_id, kind, envelope, updated_at, deleted)
     VALUES ($1, $2, $3::jsonb, $4, $5)
     ON CONFLICT (record_id) DO UPDATE
       SET envelope = EXCLUDED.envelope, updated_at = EXCLUDED.updated_at, deleted = EXCLUDED.deleted
       WHERE apex_sync_records.updated_at < EXCLUDED.updated_at`,
    values
  )
}

async function deleteAllRemoteRecords(client: SyncDatabaseClient): Promise<void> {
  await client.query('DELETE FROM apex_sync_records')
}

/** 用当前同步密钥试解密远端样本记录，校验密钥正确性 */
async function verifyKeyAgainstRemote(client: SyncDatabaseClient, syncKey: string): Promise<boolean> {
  const result = await client.query(
    'SELECT record_id, kind, envelope FROM apex_sync_records WHERE deleted = FALSE LIMIT 3'
  )
  for (const row of result.rows as Array<Record<string, unknown>>) {
    const recordId = asString(row.record_id, 256)
    const kind = asString(row.kind, 32) as SyncRecordKind | null
    if (!recordId || !kind || !VALID_KINDS.has(kind)) continue
    try {
      await decryptSyncRecord(recordId, kind, row.envelope, syncKey)
    } catch {
      return false
    }
  }
  return true
}

async function openVerifiedClient(type = activeDatabase(), verifyKey = false): Promise<{ client: SyncDatabaseClient; syncKey: string }> {
  const state = persisted(type)
  if (!state.connection) throw new CloudSyncError('connection', '尚未配置数据库连接')
  const password = decryptBlob(state.connection.passwordBlob)
  if (password === null) throw new CloudSyncError('connection', '数据库密码不可用，请重新测试连接')
  const syncKey = decryptBlob(state.syncKeyBlob)
  if (!syncKey) throw new CloudSyncError('key', '尚未设置同步密钥')
  const client = await connectWith({ ...state.connection, type }, password)
  try {
    await ensureSchema(client)
    if (verifyKey && !(await verifyKeyAgainstRemote(client, syncKey))) throw new CloudSyncError('key', SYNC_KEY_ERROR)
  } catch (error) {
    await client.end().catch(() => undefined)
    throw error
  }
  return { client, syncKey }
}

/**
 * 执行一次完整同步：拉取远端 → 三方合并 → 应用拉取 → 推送变更。
 * 单条记录失败（解密、校验、写入）只计入 skipped / 错误日志，不中断其他记录。
 */
export async function syncNow(fromGitHubAction = false): Promise<string | null> {
  if (!activeBackend()) return null
  const github = activeBackend() === 'github'
  const type = activeDatabase()
  const state = github ? gitHubState() : persisted(type)
  if (!state.enabled || syncing || githubSyncing || ((githubBusy || databaseBusy) && !fromGitHubAction)) return null
  syncing = !github
  githubSyncing = github
  if (github) githubError = undefined
  else delete databaseErrors[type]
  broadcastState()

  const shadow: ShadowState = { ...state.shadow }
  const result: CloudSyncResult = { pushed: 0, pulled: 0, deleted: 0, skipped: 0, conflicts: 0 }
  let appliedRemoteChanges = false
  let pulledShadow: ShadowState | undefined
  let databaseClient: SyncDatabaseClient | undefined

  try {
    let syncKey: string
    let remoteRows: Map<string, RemoteRow>
    let repo: GitHubSyncRepository | undefined
    let needsKey = false
    let skipped = new Set<string>()
    if (github) {
      const githubState = state as GitHubSyncPersistent
      repo = githubRepository(githubState)
      needsKey = (await repo.inspect()).needsKey
      syncKey = (await recoverGitHubRotation(repo, githubState)) ?? ''
      if (!syncKey) throw new GitHubSyncError('请先配置同步密钥。')
      if (!needsKey && githubState.commitSha) throw new GitHubSyncError('仓库的同步密钥校验文件已丢失，请恢复同步目录。')
      await repo.verifyKey(syncKey)
      const read = await repo.readRecords(syncKey)
      remoteRows = read.rows
      skipped = read.skipped
      result.skipped = skipped.size
    } else {
      const connection = await openVerifiedClient()
      databaseClient = connection.client
      syncKey = connection.syncKey
      remoteRows = await fetchRemoteRows(databaseClient)
    }
    const pending = new Map<string, SyncRecordEnvelope>()
    const pushRecord = async (id: string, kind: SyncRecordKind, envelope: SyncRecordEnvelope, time: number, deleted: boolean) => {
      if (repo) pending.set(id, envelope)
      else if (databaseClient) await upsertRemoteRecord(databaseClient, id, kind, envelope, time, deleted)
    }
    const localRecords = collectLocalRecords(syncKey)
    for (const id of skipped) localRecords.delete(id)
    const localEntries: LocalSyncEntry[] = [...localRecords.values()].map(
      ({ recordId, kind, hash }) => ({ recordId, kind, hash })
    )
    const remoteEntries: RemoteSyncEntry[] = [...remoteRows.values()].map(
      ({ recordId, kind, updatedAt, deleted }) => ({ recordId, kind, updatedAt, deleted })
    )
    const plan = planMerge(localEntries, remoteEntries, shadow)
    result.conflicts = plan.conflicts

    // 1. 远端删除墓碑：先删主机，再删凭证（避免主机引用悬空窗口期被使用）
    for (const action of [...plan.pullDelete].sort((a) => (a.kind === 'host' ? -1 : 1))) {
      try {
        if (action.kind === 'host') deleteHostForSync(action.recordId.slice('host:'.length))
        else if (action.kind === 'password') {
          deletePasswordForSync(action.recordId.slice('password:'.length))
        } else deleteKeyForSync(action.recordId.slice('key:'.length))
        markDeleted(shadow, action.recordId, remoteRows.get(action.recordId)?.updatedAt ?? 0)
        result.deleted += 1
        appliedRemoteChanges = true
      } catch (error) {
        console.error('[cloud-sync] 删除本地记录失败', action.recordId)
        result.skipped += 1
      }
    }

    // 2. 拉取应用：先凭证后主机，保证主机引用可解析
    const pullOrder = (kind: SyncRecordKind): number =>
      kind === 'password' ? 0 : kind === 'key' ? 1 : 2
    for (const action of [...plan.pull].sort((a, b) => pullOrder(a.kind) - pullOrder(b.kind))) {
      const row = remoteRows.get(action.recordId)
      if (!row) continue
      try {
        const payload = await decryptSyncRecord(action.recordId, action.kind, row.envelope, syncKey)
        if (action.kind === 'password') {
          const entry = asSyncPassword(payload.data)
          if (!entry || `password:${entry.id}` !== action.recordId) throw new Error('密码记录无效')
          upsertPasswordForSync(entry)
          markPulled(shadow, action.recordId, hashRecordData(entry, syncKey), row.updatedAt)
        } else if (action.kind === 'key') {
          const entry = asSyncKey(payload.data)
          if (!entry || `key:${entry.id}` !== action.recordId) throw new Error('密钥记录无效')
          await upsertKeyForSync(entry)
          markPulled(shadow, action.recordId, hashRecordData(entry, syncKey), row.updatedAt)
        } else {
          const host = asSyncHost(payload.data)
          if (!host || `host:${host.id}` !== action.recordId) throw new Error('主机记录无效')
          upsertHostForSync(host)
          markPulled(shadow, action.recordId, hashRecordData(host, syncKey), row.updatedAt)
        }
        result.pulled += 1
        appliedRemoteChanges = true
      } catch (error) {
        // 解密失败（密钥错误 / 记录被篡改）或校验失败：跳过该记录
        console.error('[cloud-sync] 拉取记录失败', action.recordId)
        result.skipped += 1
      }
    }

    pulledShadow = { ...shadow }
    // 3. 推送：本地新增 / 变更的记录加密上传
    const now = Date.now()
    for (const action of plan.push) {
      const record = localRecords.get(action.recordId)
      if (!record) continue
      try {
        const envelope = await encryptSyncRecord(
          action.recordId,
          action.kind,
          { updatedAt: now, data: record.data },
          syncKey
        )
        await pushRecord(action.recordId, action.kind, envelope, now, false)
        markPushed(shadow, action.recordId, record.hash, now, false)
        result.pushed += 1
      } catch (error) {
        console.error('[cloud-sync] 推送记录失败', action.recordId)
        result.skipped += 1
      }
    }

    // 4. 本地删除：上传墓碑
    for (const action of plan.pushTombstone) {
      try {
        const envelope = await encryptSyncRecord(
          action.recordId,
          action.kind,
          { updatedAt: now, data: null },
          syncKey
        )
        await pushRecord(action.recordId, action.kind, envelope, now, true)
        markPushed(shadow, action.recordId, '', now, true)
        result.pushed += 1
      } catch (error) {
        console.error('[cloud-sync] 推送墓碑失败', action.recordId)
        result.skipped += 1
      }
    }

    // 5. 清理双方均已不存在的 shadow 残留
    for (const recordId of plan.prune) if (!skipped.has(recordId)) delete shadow[recordId]

    if (repo) {
      const keyCheck = needsKey ? undefined : await makeGitHubKeyCheck(syncKey)
      await repo.write(pending, keyCheck)
      githubNeedsKey = true
      store.set('github', { ...gitHubState(), shadow, ...(result.skipped ? {} : { lastSyncAt: now }), lastResult: result, commitSha: repo.commitSha })
    } else {
      saveDatabase(type, { shadow, lastSyncAt: now, lastResult: result })
    }
  } catch (error) {
    if (github) {
      githubError = (result.pulled || result.deleted ? '已应用拉取的记录。' : '') + githubMessage(error)
      if (pulledShadow) {
        store.set('github', { ...gitHubState(), shadow: pulledShadow, lastResult: { ...result, pushed: 0 } })
      }
    } else {
      const classified = classifyError(error)
      console.error('[cloud-sync]', classified.message)
      databaseErrors[type] = { code: classified.code, message: classified.message }
    }
  } finally {
    await databaseClient?.end().catch(() => undefined)
    syncing = false
    githubSyncing = false
    broadcastState()
    if (appliedRemoteChanges) broadcastApplied()
  }
  return (github ? githubError : databaseErrors[type]?.message) ?? null
}

/** 本地主机 / 凭证变更后防抖触发同步（仅启用时生效） */
export function notifyLocalChange(): void {
  if (!(activeBackend() === 'github' ? gitHubState().enabled : persisted().enabled)) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void syncNow()
  }, LOCAL_CHANGE_DEBOUNCE_MS)
  debounceTimer.unref()
}

/** 初始化云同步：启用状态下启动时同步一次并定时拉取 */
export function initCloudSync(): void {
  const startup = setTimeout(() => void syncNow(), STARTUP_SYNC_DELAY_MS)
  startup.unref()
  const interval = setInterval(() => void syncNow(), AUTO_SYNC_INTERVAL_MS)
  interval.unref()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 注册云同步 IPC（白名单：状态、连接、密钥、启停、同步、清空） */
async function makeGitHubKeyCheck(key: string): Promise<SyncRecordEnvelope> {
  return encryptSyncRecord(gitHubKeyCheckId, 'key', { updatedAt: Date.now(), data: gitHubKeyCheckId }, key)
}

async function recoverGitHubRotation(repo: GitHubSyncRepository, state: GitHubSyncPersistent): Promise<string | null> {
  const previous = decryptBlob(state.syncKeyBlob)
  if (!state.rotationKeyBlob) return previous
  const pending = decryptBlob(state.rotationKeyBlob)
  const { rotationKeyBlob, ...clean } = state
  if (pending) {
    try {
      await repo.verifyKey(pending)
      store.set('github', { ...clean, syncKeyBlob: rotationKeyBlob })
      githubGeneratedKey = pending
      return pending
    } catch (error) {
      if (!previous) throw error
      await repo.verifyKey(previous)
    }
  }
  store.set('github', clean)
  return previous
}

function cancelQueuedSync(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = null
}

function switchBackend(backend: CloudSyncBackend): void {
  cancelQueuedSync()
  store.set('activeBackend', backend)
}

async function runGitHubAction(input: GitHubSyncAction): Promise<GitHubSyncResponse> {
  const reply = (error?: string, key?: string): GitHubSyncResponse => ({ view: githubView(), error, key })
  if (!input || input.action === 'state') return reply()
  if (input.action === 'copy' || input.action === 'discard') {
    if (input.action === 'copy') {
      if (!githubGeneratedKey) return reply('没有可复制的新同步密钥。')
      try { clipboard.writeText(githubGeneratedKey) } catch { return reply('复制失败，请重试。') }
    }
    githubGeneratedKey = null
    return reply()
  }
  if (githubBusy || databaseBusy || githubSyncing || syncing) return reply('同步操作正在执行，请稍后再试。')
  githubBusy = true
  broadcastState()
  try {
    const state = gitHubState()
    if (input.action === 'clear-connection') {
      if (state.rotationKeyBlob) return reply('密钥更换尚未完成，请先恢复同步。')
      if (activeBackend() === 'github') cancelQueuedSync()
      store.set('github', { enabled: false, shadow: {}, syncKeyBlob: state.syncKeyBlob })
      githubNeedsKey = null
      githubGeneratedKey = null
      githubError = undefined
      return reply()
    }
    if (input.action === 'test') {
      const owner = typeof input.owner === 'string' ? input.owner.trim() : ''
      const repository = typeof input.repository === 'string' ? input.repository.trim() : ''
      if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(owner) || !/^[a-zA-Z0-9_.-]{1,100}$/.test(repository) || /^\.{1,2}$/.test(repository)) {
        return reply('请填写有效的仓库所有者和名称。')
      }
      const sameRepository = state.connection?.owner.toLowerCase() === owner.toLowerCase() && state.connection?.repository.toLowerCase() === repository.toLowerCase()
      if (!sameRepository && state.enabled && activeBackend() === 'github') return reply('请先关闭同步，再更换仓库。')
      const enteredToken = typeof input.token === 'string' ? input.token.trim() : ''
      const token = enteredToken || (sameRepository ? decryptBlob(state.connection?.tokenBlob) : null)
      if (!token || token.length > 512 || !/^[a-zA-Z0-9_]+$/.test(token)) return reply('请填写有效的 GitHub 访问令牌。')
      const repo = new GitHubSyncRepository({ owner, repository }, token)
      const { needsKey } = await repo.inspect(true)
      await repo.testWrite()
      const connection = { owner, repository, tokenBlob: sealSecret(token) }
      store.set('github', sameRepository ? { ...state, connection } : {
        shadow: {}, enabled: false, connection, syncKeyBlob: state.connection ? undefined : state.syncKeyBlob
      })
      if (!sameRepository) githubGeneratedKey = null
      githubNeedsKey = needsKey
      githubError = undefined
      return reply()
    }
    if (input.action === 'activate-database') {
      const type = databaseType(input.type)
      const db = persisted(type)
      if (!db.connection || !db.syncKeyBlob) return reply('请先测试数据库连接并配置同步密钥。')
      const { client } = await openVerifiedClient(type, true)
      await client.end().catch(() => undefined)
      store.set('activeDatabase', type)
      switchBackend('database')
      saveDatabase(type, { enabled: true })
      return reply((await syncNow(true)) ?? undefined)
    }
    if (input.action === 'stop') {
      if (activeBackend() !== 'github') return reply('当前未使用 GitHub 同步。')
      cancelQueuedSync()
      store.set('github', { ...state, enabled: false })
      githubError = undefined
      return reply()
    }
    if (input.action === 'start' && activeBackend() === 'github' && state.enabled) {
      const error = await syncNow(true)
      return reply(error ?? undefined, githubGeneratedKey ?? undefined)
    }
    if (!['import', 'start', 'clear', 'rotate'].includes(input.action)) return reply('无法识别同步操作。')
    if ((input.action === 'clear' || input.action === 'rotate') && activeBackend() !== 'github') return reply('请先应用 GitHub 同步配置。')
    const repo = githubRepository(state)
    const { needsKey } = await repo.inspect()
    githubNeedsKey = needsKey
    if (input.action === 'import') {
      if (!needsKey) return reply('该仓库尚未初始化，可直接同步并生成密钥。')
      const importedKey = typeof input.key === 'string' ? input.key.trim() : ''
      if (importedKey.length < 12 || importedKey.length > 256) return reply('请输入有效的同步密钥。')
      await repo.verifyKey(importedKey)
      const previousKey = decryptBlob(state.syncKeyBlob)
      const sameKey = previousKey === importedKey
      const { rotationKeyBlob: _pending, ...current } = state
      store.set('github', { ...current, syncKeyBlob: sealSecret(importedKey), shadow: sameKey ? state.shadow : {} })
      githubError = undefined
      return reply()
    }
    const existing = await recoverGitHubRotation(repo, state)
    if (!needsKey && state.commitSha) return reply('仓库的同步密钥校验文件已丢失，请恢复同步目录。')
    if (input.action === 'start') {
      if (needsKey && !existing) return reply('仓库已有同步数据，请先导入原同步密钥。')
      await repo.testWrite()
      if (existing) await repo.verifyKey(existing)
      const created = existing ? undefined : generateSyncKey()
      const current = gitHubState()
      store.set('github', { ...current, enabled: true, syncKeyBlob: created ? sealSecret(created) : current.syncKeyBlob })
      if (created) githubGeneratedKey = created
      switchBackend('github')
      const error = await syncNow(true)
      return reply(error ?? undefined, created ?? githubGeneratedKey ?? undefined)
    }
    if (!existing || !needsKey) return reply('请先完成首次同步。')
    await repo.verifyKey(existing)
    if (input.action === 'clear') {
      cancelQueuedSync()
      // 先停用，避免远端清空成功但响应丢失时自动重新上传。
      store.set('github', { ...gitHubState(), enabled: false })
      await repo.write(new Map(), await makeGitHubKeyCheck(existing), true)
      store.set('github', { ...gitHubState(), shadow: {}, lastSyncAt: undefined, lastResult: undefined, commitSha: repo.commitSha })
      githubError = undefined
      return reply()
    }
    if (input.action === 'rotate') {
      const nextKey = generateSyncKey()
      const { rows, skipped } = await repo.readRecords(existing)
      if (skipped.size) return reply('仓库中有无法解密的记录，请修复后再更换同步密钥。')
      const rewritten = new Map<string, SyncRecordEnvelope>()
      for (const row of rows.values()) {
        const payload = await decryptSyncRecord(row.recordId, row.kind, row.envelope, existing)
        rewritten.set(row.recordId, await encryptSyncRecord(row.recordId, row.kind, payload, nextKey))
      }
      const nextBlob = sealSecret(nextKey)
      store.set('github', { ...gitHubState(), rotationKeyBlob: nextBlob })
      await repo.write(rewritten, await makeGitHubKeyCheck(nextKey))
      const { rotationKeyBlob: _pending, ...current } = gitHubState()
      const shadow: ShadowState = { ...current.shadow }
      for (const record of collectLocalRecords(existing).values()) {
        const entry = shadow[record.recordId]
        if (entry?.hash === record.hash) shadow[record.recordId] = { ...entry, hash: hashRecordData(record.data, nextKey) }
      }
      store.set('github', { ...current, syncKeyBlob: nextBlob, shadow, commitSha: repo.commitSha })
      githubGeneratedKey = nextKey
      githubError = undefined
      return reply(undefined, nextKey)
    }
    return reply()
  } catch (error) {
    const message = input.action === 'activate-database' ? '数据库连接或密钥校验失败，请检查配置。' : githubMessage(error)
    return reply(message)
  } finally {
    githubBusy = false
    broadcastState()
  }
}

export function registerCloudSyncIpc(): void {
  ipcMain.handle(IPC.GitHubSyncAction, (_event, input: GitHubSyncAction) => runGitHubAction(input))
  ipcMain.handle(IPC.CloudSyncGetState, (_e, type?: CloudSyncDatabaseType) => currentState(type === undefined ? activeDatabase() : databaseType(type)))

  ipcMain.handle(IPC.CloudSyncGetConnection, (_e, type?: CloudSyncDatabaseType): CloudSyncConnectionView | null => {
    const connection = persisted(databaseType(type)).connection
    if (!connection) return null
    const { host, port, database, user } = connection
    return { host, port, database, user }
  })

  ipcMain.handle(IPC.CloudSyncClearConnection, (_e, type: CloudSyncDatabaseType): string | null => {
    if (type !== 'postgresql' && type !== 'mysql') return '无效的数据库类型'
    if (databaseBusy || githubBusy || syncing || githubSyncing) return '请等待当前同步操作完成'
    const state = persisted(type)
    if (isActiveDatabase(type)) cancelQueuedSync()
    const cleared = { enabled: false, shadow: {} }
    if (type === 'mysql') {
      store.set('mysql', { ...cleared, syncKeyBlob: state.syncKeyBlob })
    } else {
      const { connection, lastSyncAt, lastResult, ...rest } = store.store
      store.store = { ...rest, ...cleared }
    }
    delete pendingDatabaseKeys[type]
    delete databaseErrors[type]
    broadcastState()
    return null
  })

  ipcMain.handle(
    IPC.CloudSyncTestConnection,
    async (_e, input: CloudSyncConnectionInput): Promise<string | null> => {
      if (databaseBusy || githubBusy || syncing || githubSyncing) return '请等待当前同步操作完成'
      const normalized = normalizeConnectionInput(input)
      if (typeof normalized === 'string') return normalized
      const type = databaseType(input.type)
      const state = persisted(type)
      const previous = state.connection
      const sameTarget = previous?.host === normalized.host && previous.port === normalized.port &&
        previous.database === normalized.database && previous.user === normalized.user
      if (!sameTarget && state.enabled && isActiveDatabase(type)) return '请先关闭同步，再更换数据库连接。'
      const enteredPassword = typeof input.password === 'string' ? input.password : ''
      const savedPasswordBlob = sameTarget ? previous?.passwordBlob : undefined
      const password = enteredPassword || decryptBlob(savedPasswordBlob)
      if (!password) return '请填写数据库密码'
      databaseBusy = true
      try {
        const passwordBlob = !enteredPassword && savedPasswordBlob ? savedPasswordBlob : sealSecret(password)
        const client = await connectWith({ ...normalized, type }, password)
        try {
          await ensureSchema(client)
        } finally {
          await client.end().catch(() => undefined)
        }
        const connection = { ...normalized, passwordBlob }
        if (sameTarget) {
          saveDatabase(type, { connection })
        } else {
          const reset = { enabled: false, shadow: {}, connection }
          if (type === 'mysql') {
            store.set('mysql', { ...reset, syncKeyBlob: state.syncKeyBlob })
          } else {
            const { lastSyncAt, lastResult, ...rest } = store.store
            store.store = { ...rest, ...reset }
          }
          delete databaseErrors[type]
        }
        return null
      } catch (error) {
        return errorMessage(error)
      } finally {
        databaseBusy = false
        broadcastState()
      }
    }
  )

  ipcMain.handle(IPC.CloudSyncGenerateKey, async (_e, selected?: CloudSyncDatabaseType): Promise<CloudSyncGenerateKeyResult> => {
    const type = databaseType(selected)
    if (databaseBusy || githubBusy || syncing || githubSyncing) return { key: '', copyAvailable: false, error: '请等待当前同步操作完成' }
    databaseBusy = true
    try {
      const syncKey = generateSyncKey()
      saveDatabase(type, { syncKeyBlob: safeStorage.encryptString(syncKey).toString('base64'), shadow: {} })
      pendingDatabaseKeys[type] = syncKey
      broadcastState()
      // 更换密钥后云端旧密文不可用：在线时直接清空并全量重写
      const state = persisted(type)
      if (isActiveDatabase(type) && state.enabled && state.connection) {
        try {
          const { client } = await openVerifiedClient()
          try {
            await deleteAllRemoteRecords(client)
          } finally {
            await client.end().catch(() => undefined)
          }
          return { key: syncKey, copyAvailable: true, error: await syncNow(true) }
        } catch (error) {
          console.error('[cloud-sync] 重置云端数据失败', error)
          return { key: syncKey, copyAvailable: true, error: errorMessage(error) }
        }
      }
      return { key: syncKey, copyAvailable: true, error: null }
    } finally {
      databaseBusy = false
    }
  })

  ipcMain.handle(IPC.CloudSyncCopyGeneratedKey, (_e, selected?: CloudSyncDatabaseType): boolean => {
    const type = databaseType(selected)
    const pendingGeneratedSyncKey = pendingDatabaseKeys[type]
    if (!pendingGeneratedSyncKey) return false
    try {
      clipboard.writeText(pendingGeneratedSyncKey)
      delete pendingDatabaseKeys[type]
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle(IPC.CloudSyncSetKey, async (_e, key: string, selected?: CloudSyncDatabaseType): Promise<string | null> => {
    const type = databaseType(selected)
    if (databaseBusy || githubBusy || syncing || githubSyncing) return '请等待当前同步操作完成'
    databaseBusy = true
    try {
      if (typeof key !== 'string' || key.trim().length < 12) return '同步密钥无效'
      const syncKey = key.trim()
      delete pendingDatabaseKeys[type]
      const state = persisted(type)
      // 云端已有数据时先校验密钥可解密，避免错误密钥污染云端
      if (state.connection) {
        const password = decryptBlob(state.connection.passwordBlob)
        if (password !== null) {
          try {
            const client = await connectWith({ ...state.connection, type }, password)
            try {
              await ensureSchema(client)
              if (!(await verifyKeyAgainstRemote(client, syncKey))) return SYNC_KEY_ERROR
            } finally {
              await client.end().catch(() => undefined)
            }
          } catch (error) {
            console.error('[cloud-sync] 校验同步密钥失败', error)
            return errorMessage(error)
          }
        }
      }
      saveDatabase(type, { syncKeyBlob: safeStorage.encryptString(syncKey).toString('base64'), shadow: {} })
      broadcastState()
      return null
    } finally {
      databaseBusy = false
    }
  })

  ipcMain.handle(IPC.CloudSyncSetEnabled, async (_e, enabled: boolean, selected?: CloudSyncDatabaseType): Promise<string | null> => {
    const type = databaseType(selected)
    if (databaseBusy || githubBusy || syncing || githubSyncing) return '请等待当前同步操作完成'
    if (enabled) {
      if (!isActiveDatabase(type)) return '请先应用数据库同步配置'
      const state = persisted(type)
      if (!state.connection) return '请先测试数据库连接'
      if (!state.syncKeyBlob) return '请先生成或填写同步密钥'
      databaseBusy = true
      try {
        const { client } = await openVerifiedClient(type, true)
        await client.end().catch(() => undefined)
        saveDatabase(type, { enabled: true })
        broadcastState()
        return await syncNow(true)
      } catch (error) {
        return errorMessage(error)
      } finally {
        databaseBusy = false
        broadcastState()
      }
    }
    if (!isActiveDatabase(type)) return '请先应用数据库同步配置'
    saveDatabase(type, { enabled: false })
    delete databaseErrors[type]
    broadcastState()
    return null
  })

  ipcMain.handle(IPC.CloudSyncSyncNow, (_e, type?: CloudSyncDatabaseType) => isActiveDatabase(databaseType(type)) ? syncNow() : '请先应用数据库同步配置')

  ipcMain.handle(IPC.CloudSyncClearRemote, async (_e, selected?: CloudSyncDatabaseType): Promise<string | null> => {
    const type = databaseType(selected)
    if (!isActiveDatabase(type) || databaseBusy || syncing || githubBusy || githubSyncing) return '当前无法清空数据库同步数据'
    databaseBusy = true
    try {
      const { client } = await openVerifiedClient()
      try {
        await deleteAllRemoteRecords(client)
      } finally {
        await client.end().catch(() => undefined)
      }
      saveDatabase(type, { shadow: {} })
      broadcastState()
      return null
    } catch (error) {
      const classified = classifyError(error)
      console.error('[cloud-sync] 清空云端数据失败', classified.message)
      return classified.message
    } finally {
      databaseBusy = false
    }
  })
}
