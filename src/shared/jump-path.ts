import type { HostConfig, JumpHost } from '@shared/types'

/** 展开可引用上游跳板的有序路径。返回顺序为客户端到目标。 */
export function resolveJumpPath(target: HostConfig, savedHosts: HostConfig[]): HostConfig[] {
  const hosts = new Map(savedHosts.map((host) => [host.id, host]))
  const result: HostConfig[] = []
  const activeIds = new Set([target.id])
  const endpoint = (host: Pick<HostConfig, 'host' | 'port'>) => JSON.stringify([
    host.host.trim().toLowerCase(), host.port
  ])
  const usedEndpoints = new Set([endpoint(target)])

  function add(node: JumpHost, position: string): void {
    if (!node || (node.type !== 'saved' && node.type !== 'direct')) {
      throw new Error(`跳板 ${position} 的配置无效`)
    }
    let host: HostConfig
    if (node.type === 'saved') {
      if (activeIds.has(node.hostId)) throw new Error(`跳板 ${position} 存在循环引用`)
      const saved = hosts.get(node.hostId)
      if (!saved) throw new Error(`跳板 ${position} 引用的主机已移除`)
      activeIds.add(saved.id)
      saved.jumps?.forEach((jump, index) => add(jump, `${position}.${index + 1}`))
      activeIds.delete(saved.id)
      host = saved
    } else {
      if (typeof node.host !== 'string' || !node.host.trim() || typeof node.username !== 'string' ||
        !node.username.trim() || !Number.isInteger(node.port) || node.port < 1 || node.port > 65535 ||
        !node.auth || (node.auth.type !== 'password' && node.auth.type !== 'key') ||
        (node.auth.type === 'key' && (typeof node.auth.keyId !== 'string' || !node.auth.keyId))) {
        throw new Error(`跳板 ${position} 的地址、端口、用户或认证配置无效`)
      }
      const auth = node.auth.type === 'password'
        ? { type: 'password' as const, passwordId: node.auth.passwordId }
        : { type: 'key' as const, keyId: node.auth.keyId }
      host = { id: `jump-${position}`, label: node.host, host: node.host.trim(), port: node.port, username: node.username.trim(), auth }
    }
    const key = endpoint(host)
    if (usedEndpoints.has(key)) throw new Error(`跳板 ${position} 的地址与端口在连接路径中重复`)
    usedEndpoints.add(key)
    result.push(host)
  }

  target.jumps?.forEach((node, index) => add(node, String(index + 1)))
  return result
}

/** 从 IPC、备份或同步读取时只保留跳板配置允许的字段。 */
export function parseJumpHosts(value: unknown): JumpHost[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('跳板列表无效')
  const text = (field: unknown, max = 1024): field is string =>
    typeof field === 'string' && Boolean(field.trim()) && field.length <= max

  return value.map((node, index) => {
    const invalid = new Error(`跳板 ${index + 1} 的配置无效`)
    if (!node || typeof node !== 'object') throw invalid
    if (node.type === 'saved' && text(node.hostId, 128)) {
      return { type: 'saved', hostId: node.hostId }
    }
    if (node.type !== 'direct' || !text(node.host) || !text(node.username) ||
      !Number.isInteger(node.port) || node.port < 1 || node.port > 65535 || !node.auth) {
      throw invalid
    }
    const base = { type: 'direct' as const, host: node.host.trim(), port: node.port as number, username: node.username.trim() }
    if (node.auth.type === 'key' && text(node.auth.keyId, 128)) {
      return { ...base, auth: { type: 'key', keyId: node.auth.keyId } }
    }
    if (node.auth.type === 'password') {
      if (node.auth.passwordId === undefined) return { ...base, auth: { type: 'password' } }
      if (text(node.auth.passwordId, 128)) {
        return { ...base, auth: { type: 'password', passwordId: node.auth.passwordId } }
      }
    }
    throw invalid
  })
}
