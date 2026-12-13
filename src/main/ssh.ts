import { Client, ClientChannel, ConnectConfig } from 'ssh2'
import { randomBytes, randomUUID } from 'node:crypto'
import { app } from 'electron'
import { join } from 'node:path'
import { HostTrustStore, identifyHost } from './host-trust'
import type { HostTrustRequest, HostIdentity, KeyboardAuthChallenge } from '@shared/types'
import { readFileSync } from 'node:fs'
import type { WebContents } from 'electron'
import type { HostConfig, SessionStatus, SshExecResult, TermSize } from '@shared/types'
import { IPC } from '@shared/types'
import { addRecent } from './recents'
import { SessionTunnels } from './session-tunnels'
import type { TunnelAction } from '@shared/types'
import { listHosts, updateHost } from './hosts'
import { resolveJumpPath } from '@shared/jump-path'
import { resolveKeyPassphrase, resolveKeyPath, resolvePassword } from './credentials'

/**
 * ssh2 会话管理器：每个会话一个 ssh2 Client + shell 通道，按 sessionId 隔离，支撑多标签。
 * 所有状态变化（含认证失败、网络错误）都转成 ssh:status 事件发给渲染端，不向 IPC 抛异常。
 * 会话与 webContents 绑定但可 retarget——「移到新窗口」时数据流改发新窗口，通道不断。
 */
interface Session {
  client: Client
  stream: ClientChannel | null
  /** 数据/状态事件的投递目标（迁窗时改绑） */
  wc: WebContents
  host: HostConfig
  directoryProbe: DirectoryProbe | null
  trust?: { request: HostTrustRequest; verify: (accepted: boolean) => void }
  trustError?: string
  keyboardAuth?: { request: KeyboardAuthChallenge; finish: (answers: string[]) => void }
  keyboardAuthRounds?: number
  tunnels?: SessionTunnels
  jumpClients: Client[]
  jumpStreams: ClientChannel[]
}

interface DirectoryProbe {
  marker: Buffer
  output: Buffer[]
  received: Buffer
  timeout: NodeJS.Timeout
  resolve: (path: string) => void
  reject: (error: Error) => void
}

const sessions = new Map<string, Session>()

export function activeSessionCount(): number {
  return sessions.size
}

/** 同一 sessionId 可被重连复用，异步回调只能操作注册时对应的那一代会话。 */
function isCurrentSession(sessionId: string, session: Session): boolean {
  return sessions.get(sessionId) === session
}

function send(wc: WebContents, channel: string, payload: unknown): void {
  if (!wc.isDestroyed()) wc.send(channel, payload)
}

function sendStatus(session: Session, sessionId: string, status: SessionStatus, message?: string): void {
  send(session.wc, IPC.SshStatus, { sessionId, status, message })
}

function cancelDirectoryProbe(session: Session, message: string): void {
  const probe = session.directoryProbe
  if (!probe) return
  session.directoryProbe = null
  clearTimeout(probe.timeout)
  probe.reject(new Error(message))
}

function buildConnectConfig(host: HostConfig): ConnectConfig {
  const base: ConnectConfig = {
    host: host.host,
    port: host.port,
    username: host.username,
    tryKeyboard: true,
    // 禁用交互式调试输出，保持默认算法协商
    debug: undefined
  }
  if (host.auth.type === 'password') {
    // 优先解析密码库引用（safeStorage 解密），否则用主机上直接保存的明文
    const password = host.auth.passwordId
      ? resolvePassword(host.auth.passwordId)
      : host.auth.password
    if (host.auth.passwordId && !password) throw new Error('密码不可用（凭证库条目缺失或解密失败）')
    return password ? { ...base, password } : base
  }
  const keyPath = host.auth.keyId ? resolveKeyPath(host.auth.keyId) : host.auth.privateKeyPath
  if (!keyPath) throw new Error('私钥不可用（凭证库条目缺失）')
  return {
    ...base,
    privateKey: readFileSync(keyPath),
    passphrase: host.auth.keyId
      ? resolveKeyPassphrase(host.auth.keyId) || host.auth.passphrase || undefined
      : host.auth.passphrase || undefined
  }
}

export function connect(wc: WebContents, sessionId: string, host: HostConfig, size: TermSize): void {
  // 同 id 重复连接先清理旧会话（重连复用同一 sessionId）
  disconnect(sessionId)

  const client = new Client()
  const session: Session = { client, stream: null, wc, host, directoryProbe: null, jumpClients: [], jumpStreams: [] }
  sessions.set(sessionId, session)
  sendStatus(session, sessionId, 'connecting')

  attachKeyboardAuth(client, session, sessionId, host)
  client
    .on('ready', () => {
      if (!isCurrentSession(sessionId, session)) {
        client.end()
        return
      }
      client.shell(
        { term: 'xterm-256color', cols: size.cols, rows: size.rows },
        (err, stream) => {
          if (err) {
            if (isCurrentSession(sessionId, session)) {
              sendStatus(session, sessionId, 'error', err.message)
              disposeSession(sessionId, session)
            }
            client.end()
            return
          }
          if (!isCurrentSession(sessionId, session)) {
            // 连接建立过程中标签已被关闭，或已由新一代连接替换
            stream.close()
            client.end()
            return
          }
          session.stream = stream
          stream.on('data', (data: Buffer) => {
            if (!isCurrentSession(sessionId, session)) return
            if (session.directoryProbe) {
              consumeDirectoryProbe(session, data)
              return
            }
            send(session.wc, IPC.SshData, { sessionId, data })
          })
          stream.stderr.on('data', (data: Buffer) => {
            if (!isCurrentSession(sessionId, session)) return
            send(session.wc, IPC.SshData, { sessionId, data })
          })
          stream.on('close', () => {
            cancelDirectoryProbe(session, 'SSH 通道已关闭')
            if (isCurrentSession(sessionId, session)) {
              sendStatus(session, sessionId, 'closed')
              disposeSession(sessionId, session)
            }
            client.end()
          })
          if (isCurrentSession(sessionId, session)) {
            try {
              const saved = listHosts().find((entry) => entry.id === host.id)
              session.tunnels = new SessionTunnels(client, saved?.tunnels, (rules) => {
                send(session.wc, IPC.SshTunnelChanged, { sessionId, rules })
              }, (tunnels) => {
                const current = listHosts().find((entry) => entry.id === host.id)
                if (!current) throw new Error('请先保存主机，再保存隧道规则')
                updateHost(current.id, { ...current, tunnels })
              })
              session.tunnels.autoStart()
            } catch {
              // 无效旧配置不能中断已经建立的 SSH 会话。
            }
            sendStatus(session, sessionId, 'connected')
            addRecent(host)
          }
        }
      )
    })
    .on('error', (err) => {
      cancelDirectoryProbe(session, err.message)
      if (isCurrentSession(sessionId, session)) {
        const error = session.trustError ?? err.message
        const message = session.jumpClients.length ? `目标（${host.host}:${host.port}）连接失败：${error}` : error
        sendStatus(session, sessionId, 'error', message)
        disposeSession(sessionId, session)
      }
    })
    .on('close', () => {
      // 仅在还未通过 stream close 上报过时兜底
      if (isCurrentSession(sessionId, session)) {
        sendStatus(session, sessionId, 'closed')
        disposeSession(sessionId, session)
      }
    })

  void connectThroughPath(session, sessionId).catch((error: unknown) => {
    if (!isCurrentSession(sessionId, session)) return
    sendStatus(session, sessionId, 'error', session.trustError ?? (error instanceof Error ? error.message : String(error)))
    disposeSession(sessionId, session)
  })
}

function attachKeyboardAuth(client: Client, session: Session, sessionId: string, host: HostConfig): void {
  client.on('keyboard-interactive', (name, instructions, _language, prompts, finish) => {
      if (!isCurrentSession(sessionId, session)) return
      session.keyboardAuthRounds = (session.keyboardAuthRounds ?? 0) + 1
      if (session.keyboardAuthRounds > 12 || session.wc.isDestroyed()) {
        sendStatus(session, sessionId, 'error', '连接验证超出轮次限制或窗口已关闭')
        disconnect(sessionId)
        return
      }
      if (prompts.length === 0) {
        finish([])
        return
      }
      const request = { sessionId, requestId: randomUUID(), address: `${host.username}@${host.host}:${host.port}`, name, instructions, prompts: prompts.map(({ prompt, echo }) => ({ prompt, echo: echo === true })) }
      session.keyboardAuth = { request, finish }
      send(session.wc, IPC.SshKeyboardAuthChallenge, request)
    })
}

function verifiedConfig(session: Session, sessionId: string, host: HostConfig): ConnectConfig {
  return {
    ...buildConnectConfig(host),
    readyTimeout: 120000,
      hostVerifier: (key: Buffer, verify: (accepted: boolean) => void) => {
        try {
          const identity = identifyHost(host.host, host.port, key)
          const previous = hostTrustStore().find(identity.host, identity.port)
          if (previous?.fingerprint === identity.fingerprint) {
            verify(true)
            return
          }
          const request = { sessionId, requestId: randomUUID(), identity, previous }
          if (previous) {
            session.trustError = '主机指纹已变更，连接已拒绝'
            send(session.wc, IPC.SshHostTrustRequest, request)
            verify(false)
            return
          }
          session.trust = { request, verify }
          send(session.wc, IPC.SshHostTrustRequest, request)
        } catch {
          session.trustError = '无法读取主机信任记录，连接已拒绝'
          verify(false)
        }
      }
  }
}

async function connectThroughPath(session: Session, sessionId: string): Promise<void> {
  const hops = resolveJumpPath(session.host, session.host.jumps?.length ? listHosts() : [])
  let sock: ClientChannel | undefined
  for (const [index, hop] of hops.entries()) {
    const stage = `跳板 ${index + 1}（${hop.host}:${hop.port}）`
    sendStatus(session, sessionId, 'connecting', `正在连接${stage}`)
    const client = new Client()
    session.jumpClients.push(client)
    attachKeyboardAuth(client, session, sessionId, hop)
    await new Promise<void>((resolve, reject) => {
      client.once('ready', resolve)
      client.on('error', (error) => {
        const message = `${stage}连接失败：${session.trustError ?? error.message}`
        if (isCurrentSession(sessionId, session)) {
          sendStatus(session, sessionId, 'error', message)
          disposeSession(sessionId, session)
        }
        reject(new Error(message))
      })
      client.once('close', () => {
        const message = `${stage}连接已关闭`
        if (isCurrentSession(sessionId, session)) {
          sendStatus(session, sessionId, 'error', message)
          disposeSession(sessionId, session)
        }
        reject(new Error(message))
      })
      try {
        client.connect({ ...verifiedConfig(session, sessionId, hop), sock })
      } catch (error) {
        reject(new Error(`${stage}连接失败：${error instanceof Error ? error.message : String(error)}`))
      }
    })
    if (!isCurrentSession(sessionId, session)) return
    const next = hops[index + 1] ?? session.host
    const nextStage = index + 1 < hops.length ? `跳板 ${index + 2}` : '目标'
    sock = await new Promise<ClientChannel>((resolve, reject) => {
      client.forwardOut('127.0.0.1', 0, next.host, next.port, (error, channel) => {
        if (error) reject(new Error(`${stage}无法建立到${nextStage}的通道：${error.message}`))
        else if (!isCurrentSession(sessionId, session)) {
          channel.destroy()
          reject(new Error('会话已关闭'))
        } else {
          session.jumpStreams.push(channel)
          resolve(channel)
        }
      })
    })
  }
  if (!isCurrentSession(sessionId, session)) return
  if (hops.length) sendStatus(session, sessionId, 'connecting', `正在连接目标（${session.host.host}:${session.host.port}）`)
  session.client.connect({ ...verifiedConfig(session, sessionId, session.host), sock })
}

export function answerKeyboardAuth(wc: WebContents, sessionId: string, requestId: string, answers: unknown): void {
  const session = sessions.get(sessionId)
  const pending = session?.keyboardAuth
  if (!session || session.wc !== wc || pending?.request.requestId !== requestId) return
  if (answers === null) {
    session.keyboardAuth = undefined
    sendStatus(session, sessionId, 'error', '已取消连接验证')
    disconnect(sessionId)
    return
  }
  if (!Array.isArray(answers) || answers.length !== pending.request.prompts.length ||
      !answers.every((answer) => typeof answer === 'string')) return
  session.keyboardAuth = undefined
  pending.finish(answers)
}

export function hostTrustStore(): HostTrustStore {
  return new HostTrustStore(join(app.getPath('userData'), 'known_hosts.json'))
}

export function removeHostTrust(identity: HostIdentity): void {
  hostTrustStore().remove(identity)
}

export function answerHostTrust(wc: WebContents, sessionId: string, requestId: string, accepted: boolean): void {
  const session = sessions.get(sessionId)
  const pending = session?.trust
  if (!session || session.wc !== wc || !pending || pending.request.requestId !== requestId) return
  session.trust = undefined
  if (accepted === true) {
    try {
      hostTrustStore().trust(pending.request.identity)
    } catch {
      session.trustError = '无法保存主机信任记录，连接已拒绝'
      pending.verify(false)
      return
    }
  } else {
    session.trustError = '已取消主机身份确认'
  }
  pending.verify(accepted === true)
}

export function write(sessionId: string, data: string): void {
  sessions.get(sessionId)?.stream?.write(data)
}

/**
 * 从当前交互式 Shell 查询工作目录。
 * 查询使用 OSC 私有标记，主进程会吞掉命令回显和响应，避免污染终端画面。
 */
export function getCurrentDirectory(sessionId: string): Promise<string> {
  const session = sessions.get(sessionId)
  if (!session?.stream) return Promise.reject(new Error('会话不存在或尚未连接'))
  if (session.directoryProbe) return Promise.reject(new Error('工作目录查询正在进行'))

  const token = randomBytes(12).toString('hex')
  const marker = Buffer.from(`\x1b]777;APEX_PWD_${token};`)

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      const probe = session.directoryProbe
      if (!probe || probe.marker !== marker) return
      session.directoryProbe = null
      for (const chunk of probe.output) send(session.wc, IPC.SshData, { sessionId, data: chunk })
      reject(new Error('获取当前工作目录超时'))
    }, 1500)

    session.directoryProbe = {
      marker,
      output: [],
      received: Buffer.alloc(0),
      timeout,
      resolve,
      reject
    }
    session.stream!.write(`printf '\\033]777;APEX_PWD_${token};%s\\007' "$PWD"\r`)
  })
}

function consumeDirectoryProbe(session: Session, data: Buffer): void {
  const probe = session.directoryProbe
  if (!probe) return
  probe.output.push(data)
  probe.received = Buffer.concat([probe.received, data])

  const markerIndex = probe.received.indexOf(probe.marker)
  if (markerIndex < 0) return
  const pathStart = markerIndex + probe.marker.length
  const pathEnd = probe.received.indexOf(0x07, pathStart)
  if (pathEnd < 0) return

  const path = probe.received.subarray(pathStart, pathEnd).toString('utf8')
  clearTimeout(probe.timeout)

  // 留出一个很短的窗口吞掉命令后的换行和新提示符，终端仍保留查询前的提示符。
  setTimeout(() => {
    if (session.directoryProbe !== probe) return
    session.directoryProbe = null
    probe.resolve(path)
  }, 30)
}

/** xterm 的 cols/rows 同步给远端 pty（vim 等全屏程序依赖正确的 stty size） */
export function resize(sessionId: string, cols: number, rows: number): void {
  sessions.get(sessionId)?.stream?.setWindow(rows, cols, 0, 0)
}

export function tunnelAction(wc: WebContents, sessionId: string, action: TunnelAction) {
  const session = sessions.get(sessionId)
  if (session?.wc !== wc || !session.tunnels) throw new Error('隧道会话不可用')
  return session.tunnels.action(action)
}

export function disconnect(sessionId: string): void {
  const session = sessions.get(sessionId)
  if (!session) return
  if (session.trust || session.keyboardAuth) sendStatus(session, sessionId, 'closed')
  disposeSession(sessionId, session)
}

function disposeSession(sessionId: string, session: Session): void {
  sessions.delete(sessionId)
  cancelDirectoryProbe(session, '会话已断开')
  session.tunnels?.dispose()
  session.stream?.destroy()
  session.client.destroy()
  for (const stream of session.jumpStreams.reverse()) stream.destroy()
  for (const client of session.jumpClients.reverse()) client.destroy()
}

/** 应用退出前断开全部会话 */
export function disconnectAll(): void {
  for (const sessionId of [...sessions.keys()]) disconnect(sessionId)
}

/** 断开投递目标已销毁的孤儿会话（窗口关闭后兜底） */
export function disconnectOrphans(): void {
  for (const [sessionId, session] of sessions) {
    if (session.wc.isDestroyed()) disconnect(sessionId)
  }
}

/** 会话是否存在（迁窗前校验） */
export function has(sessionId: string): boolean {
  return sessions.has(sessionId)
}

/** 取会话的主机配置（迁窗时给新窗口恢复会话信息） */
export function getHost(sessionId: string): HostConfig | null {
  return sessions.get(sessionId)?.host ?? null
}

/** 取会话的 ssh2 Client（SFTP 通道复用同一连接） */
export function getClient(sessionId: string): Client | null {
  return sessions.get(sessionId)?.client ?? null
}

/** 把会话的数据/状态事件改投到另一个 webContents（移到新窗口，通道不断） */
export function retarget(sessionId: string, wc: WebContents): void {
  const session = sessions.get(sessionId)
  if (session) session.wc = wc
}

/**
 * 在已连接会话上执行一次性命令并返回 stdout/stderr/退出码。
 * 复用现有 ssh2 Client，不新建连接；10 秒超时后自动关闭通道并拒绝。
 */
export function exec(sessionId: string, command: string): Promise<SshExecResult> {
  const client = getClient(sessionId)
  if (!client) return Promise.reject(new Error('会话不存在或未连接'))

  return new Promise((resolve, reject) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []

    const finish = (result: SshExecResult): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }

    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(error)
    }

    client.exec(command, (err, stream) => {
      if (err) {
        fail(err)
        return
      }

      timer = setTimeout(() => {
        fail(new Error('命令执行超时'))
        try {
          stream.close()
        } catch {
          /* 通道可能已关闭 */
        }
      }, 10000)

      stream.on('data', (data: Buffer) => stdoutChunks.push(data))
      stream.stderr.on('data', (data: Buffer) => stderrChunks.push(data))
      stream.on('close', (code: number | null, signal: string | null) => {
        finish({
          code,
          signal,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8')
        })
      })
      stream.on('error', (streamErr: Error) => fail(streamErr))
    })
  })
}
