import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

import type { HostIdentity } from '@shared/types'

function endpoint(host: string, port: number): string {
  return JSON.stringify([host.trim().toLowerCase(), port])
}

export function identifyHost(host: string, port: number, key: Buffer): HostIdentity {
  if (key.length < 5) throw new Error('服务器主机密钥格式无效')
  const length = key.readUInt32BE(0)
  const algorithm = key.subarray(4, 4 + length).toString('ascii')
  if (length > key.length - 4 || !/^[a-zA-Z0-9@._+-]+$/.test(algorithm)) {
    throw new Error('服务器主机密钥算法无效')
  }
  return {
    host: host.trim().toLowerCase(),
    port,
    algorithm,
    fingerprint: `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
  }
}

function isHostIdentity(value: unknown): value is HostIdentity {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<HostIdentity>
  return typeof record.host === 'string' && !!record.host.trim() &&
    typeof record.port === 'number' && Number.isInteger(record.port) && record.port > 0 && record.port <= 65535 &&
    typeof record.algorithm === 'string' && /^[a-zA-Z0-9@._+-]+$/.test(record.algorithm) &&
    typeof record.fingerprint === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(record.fingerprint)
}

export class HostTrustStore {
  constructor(private readonly filePath: string) {}

  list(): HostIdentity[] {
    let raw: string
    try {
      raw = readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const records: unknown = JSON.parse(raw)
    if (!Array.isArray(records) || !records.every(isHostIdentity) ||
      new Set(records.map(({ host, port }) => endpoint(host, port))).size !== records.length) {
      throw new Error('本机主机信任记录无效')
    }
    return records
  }

  find(host: string, port: number): HostIdentity | undefined {
    return this.list().find((record) => endpoint(record.host, record.port) === endpoint(host, port))
  }

  trust(identity: HostIdentity): void {
    if (!isHostIdentity(identity)) throw new Error('服务器主机身份无效')
    const records = this.list()
    const previous = records.find(({ host, port }) => endpoint(host, port) === endpoint(identity.host, identity.port))
    if (!previous) this.write([...records, identity])
    else if (previous.fingerprint !== identity.fingerprint) throw new Error('主机信任记录已变更，请重新连接')
  }

  remove(identity: HostIdentity): void {
    const records = this.list()
    const remaining = records.filter((record) => endpoint(record.host, record.port) !== endpoint(identity.host, identity.port) || record.fingerprint !== identity.fingerprint)
    if (remaining.length !== records.length) this.write(remaining)
  }

  private write(records: HostIdentity[]): void {
    const temporary = `${this.filePath}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      renameSync(temporary, this.filePath)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
}
