import type { TunnelRule } from './types'

export function parseTunnelRules(value: unknown): TunnelRule[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 64) throw new Error('隧道规则列表无效')
  const idPattern = /^[\w-]{1,128}$/
  const validPort = (port: unknown): port is number => typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535
  const ids = new Set<string>()
  const endpoints = new Set<string>()
  return value.map((entry): TunnelRule => {
    if (!entry || typeof entry.id !== 'string' || !idPattern.test(entry.id) ||
        !validPort(entry.port) || typeof entry.autoStart !== 'boolean') throw new Error('隧道规则无效')
    const endpoint = `${entry.kind === 'remote' ? 'remote' : 'local'}:${entry.port}`
    if (ids.has(entry.id) || endpoints.has(endpoint)) throw new Error('此监听端口已在同一侧配置')
    ids.add(entry.id)
    endpoints.add(endpoint)
    const base = { id: entry.id, port: entry.port, autoStart: entry.autoStart }
    if (entry.kind === 'dynamic') return { ...base, kind: entry.kind }
    if ((entry.kind === 'local' || entry.kind === 'remote') && validPort(entry.targetPort) &&
        typeof entry.target === 'string' && /^[^\s\x00-\x1f\x7f]{1,253}$/.test(entry.target.trim())) {
      return { ...base, kind: entry.kind, target: entry.target.trim(), targetPort: entry.targetPort }
    }
    throw new Error('请填写有效的目标地址及 1–65535 范围内的端口')
  })
}
