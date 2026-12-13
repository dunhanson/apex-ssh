import { createConnection, createServer, type Server, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import type { Client } from 'ssh2'
import { parseTunnelRules } from '@shared/tunnel-rules'
import type { TunnelAction, TunnelRule, TunnelState } from '@shared/types'

const loopback = '127.0.0.1'

type Entry = TunnelState & { listener?: Server; streams: Set<Duplex> }

/** SOCKS5 无认证 TCP CONNECT，仅供本机回环监听使用。 */
async function socksDestination(socket: Socket): Promise<{ host: string; port: number }> {
  const read = (size: number): Promise<Buffer> => new Promise((resolve, reject) => {
    const cleanup = () => { socket.off('readable', available); socket.off('close', closed) }
    const closed = () => { cleanup(); reject(new Error('代理客户端已断开')) }
    const available = () => {
      const bytes: Buffer | null = socket.read(size)
      if (bytes) { cleanup(); resolve(bytes) }
    }
    if (socket.destroyed) { closed(); return }
    socket.on('readable', available)
    socket.once('close', closed)
    available()
  })
  const greeting = await read(2)
  if (greeting[0] !== 5 || !greeting[1] || !(await read(greeting[1])).includes(0)) {
    socket.end(Buffer.from([5, 255]))
    throw new Error('代理客户端不支持无认证模式')
  }
  socket.write(Buffer.from([5, 0]))
  const [version, command, reserved, addressType] = await read(4)
  if (version !== 5 || command !== 1 || reserved !== 0) throw new Error('代理仅支持 TCP CONNECT')
  let host: string
  if (addressType === 1) host = [...await read(4)].join('.')
  else if (addressType === 3) {
    const [length] = await read(1)
    if (!length) throw new Error('代理目标地址为空')
    host = (await read(length)).toString('ascii')
    if (!/^[\w.-]+$/.test(host)) throw new Error('代理目标域名无效')
  } else if (addressType === 4) {
    const address = await read(16)
    host = Array.from({ length: 8 }, (_, index) => address.readUInt16BE(index * 2).toString(16)).join(':')
  } else throw new Error('代理地址类型不受支持')
  const port = (await read(2)).readUInt16BE()
  if (!port) throw new Error('代理目标端口无效')
  return { host, port }
}

function socksReply(code: number): Buffer {
  return Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0])
}

export class SessionTunnels {
  private readonly entries = new Map<string, Entry>()
  private disposed = false

  constructor(private readonly client: Client, saved: TunnelRule[] | undefined,
    private readonly changed: (states: TunnelState[]) => void, private readonly save: (rules: TunnelRule[]) => void) {
    for (const rule of parseTunnelRules(saved) ?? []) this.entries.set(rule.id, this.entry(rule))
    client.on('tcp connection', (info, accept, reject) => {
      const entry = [...this.entries.values()].find((entry) => entry.rule.kind === 'remote' &&
        entry.rule.port === info.destPort && entry.status === 'running')
      if (!entry || entry.rule.kind !== 'remote') { reject(); return }
      const channel = accept()
      if (!channel) return
      const socket = createConnection(entry.rule.targetPort, entry.rule.target)
      this.link(entry, socket, channel)
    })
  }

  private entry(rule: TunnelRule): Entry {
    return { rule, status: 'stopped', streams: new Set() }
  }

  private states(): TunnelState[] {
    return [...this.entries.values()].map(({ rule, status, error }) => ({ rule, status, error }))
  }

  private change(entry: Entry, status: Entry['status'], error?: string): void {
    entry.status = status
    entry.error = error
    if (!this.disposed) this.changed(this.states())
  }

  private track(entry: Entry, stream: Duplex): void {
    entry.streams.add(stream)
    stream.on('error', () => stream.destroy())
    stream.once('close', () => entry.streams.delete(stream))
  }

  private link(entry: Entry, socket: Socket, channel: Duplex): void {
    if (!entry.streams.has(socket)) this.track(entry, socket)
    this.track(entry, channel)
    socket.once('close', () => channel.destroy())
    channel.once('close', () => socket.destroy())
    socket.pipe(channel).pipe(socket)
  }

  private async acceptLocal(entry: Entry, socket: Socket): Promise<void> {
    if (entry.status !== 'running') { socket.destroy(); return }
    this.track(entry, socket)
    socket.setTimeout(15_000, () => socket.destroy())
    const dynamic = entry.rule.kind === 'dynamic'
    try {
      const { host, port } = entry.rule.kind === 'dynamic'
        ? await socksDestination(socket)
        : { host: entry.rule.target, port: entry.rule.targetPort }
      if (entry.status !== 'running' || socket.destroyed) return
      this.client.forwardOut(loopback, socket.remotePort ?? 0, host, port, (error, channel) => {
        if (error) {
          if (dynamic) socket.end(socksReply(5))
          else socket.destroy()
          return
        }
        if (entry.status !== 'running' || socket.destroyed) { channel.destroy(); return }
        if (dynamic) socket.write(socksReply(0))
        socket.setTimeout(0)
        this.link(entry, socket, channel)
      })
    } catch {
      if (dynamic && !socket.destroyed && !socket.writableEnded) socket.end(socksReply(1))
      else if (!socket.writableEnded) socket.destroy()
    }
  }

  private async start(entry: Entry): Promise<void> {
    if (entry.status !== 'stopped' && entry.status !== 'failed') return
    this.change(entry, 'starting')
    try {
      if (entry.rule.kind === 'remote') {
        await new Promise<void>((resolve, reject) => this.client.forwardIn(loopback, entry.rule.port,
          (error) => error ? reject(new Error('服务器拒绝远程监听')) : resolve()))
      } else {
        const listener = createServer((socket) => { void this.acceptLocal(entry, socket) })
        entry.listener = listener
        await new Promise<void>((resolve, reject) => {
          listener.once('error', reject)
          listener.once('close', () => reject(new Error('监听已关闭')))
          listener.listen({ host: loopback, port: entry.rule.port, exclusive: true }, resolve)
        })
      }
      if (!this.disposed) this.change(entry, 'running')
    } catch (error) {
      entry.listener?.close()
      entry.listener = undefined
      this.change(entry, 'failed', (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? '监听端口已被占用' : (error as Error).message)
    }
  }

  private async stop(entry: Entry): Promise<void> {
    if (entry.status !== 'running') return
    this.change(entry, 'stopping')
    for (const stream of entry.streams) stream.destroy()
    try {
      if (entry.rule.kind === 'remote') {
        await new Promise<void>((resolve, reject) => this.client.unforwardIn(loopback, entry.rule.port,
          (error) => error ? reject(new Error('服务器未确认停止监听')) : resolve()))
      } else {
        await new Promise<void>((resolve, reject) => entry.listener!.close((error) => error ? reject(error) : resolve()))
        entry.listener = undefined
      }
      this.change(entry, 'stopped')
    } catch (error) {
      this.change(entry, 'running', (error as Error).message)
    }
  }

  async action(action: TunnelAction): Promise<TunnelState[]> {
    if (this.disposed) throw new Error('会话已断开')
    if (!action || !['list', 'add', 'save', 'start', 'stop', 'remove'].includes(action.type)) {
      throw new Error('隧道操作无效')
    }
    if (action.type === 'add') {
      const rules = parseTunnelRules([...this.states().map(({ rule }) => rule), action.rule])!
      const rule = rules[rules.length - 1]
      this.entries.set(rule.id, this.entry(rule))
      this.changed(this.states())
    } else if (action.type === 'save') {
      if (!Array.isArray(action.autoStart)) throw new Error('自动启动列表无效')
      const autoStart = new Set(action.autoStart)
      const rules = this.states().map(({ rule }) => ({ ...rule, autoStart: autoStart.has(rule.id) }))
      this.save(rules)
      for (const rule of rules) this.entries.get(rule.id)!.rule = rule
      this.changed(this.states())
    } else if (action.type !== 'list') {
      const entry = this.entries.get(action.id)
      if (!entry) throw new Error('找不到该转发规则')
      if (action.type === 'start') await this.start(entry)
      if (action.type === 'stop') await this.stop(entry)
      if (action.type === 'remove' && (entry.status === 'stopped' || entry.status === 'failed')) {
        this.entries.delete(action.id)
        this.changed(this.states())
      }
    }
    return this.states()
  }

  autoStart(): void {
    for (const entry of this.entries.values()) if (entry.rule.autoStart) void this.start(entry)
  }

  dispose(): void {
    this.disposed = true
    for (const entry of this.entries.values()) {
      entry.listener?.close()
      for (const stream of entry.streams) stream.destroy()
    }
    this.entries.clear()
  }
}
