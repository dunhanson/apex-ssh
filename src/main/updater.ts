import { dirname } from 'node:path'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import type { UpdateRestartImpact, UpdateStatus } from '@shared/types'
import { IPC } from '@shared/types'
import {
  classifyUpdateError,
  createInitialStatus,
  reduceUpdateEvent,
  type UpdateEvent,
  type UpdateMode
} from './updater-state'
import { fetchReleaseBody, releasePage } from './update-release'
import { activeSessionCount } from './ssh'
import { unfinishedTransferCount } from './sftp'

/**
 * 应用更新服务（electron-updater + GitHub Releases）。
 *
 * - Windows 安装版（打包）：完整能力——启动后后台检查、自动下载、退出时静默安装、
 *   用户确认后立即安装。
 * - Windows 开发环境（未打包）：仅手动检查（checkOnly），便于开发期验证更新源连通；
 *   不自动后台检查、不下载、不安装。更新源配置走项目根目录 dev-app-update.yml。
 * - 非 Windows：整体不支持，返回 unsupported，不访问更新源。
 * - 渲染端只拿状态快照、触发检查、或在确认后请求立即安装（最小 IPC 白名单）。
 * - 状态机逻辑在 updater-state.ts（纯函数），这里只做事件翻译、广播与 IPC 注册。
 */

/** 当前环境的更新能力模式 */
function updateMode(): UpdateMode {
  if (process.platform !== 'win32') return 'unsupported'
  return app.isPackaged ? 'full' : 'check-only'
}

let status: UpdateStatus | null = null
let autoUpdater: typeof import('electron-updater').autoUpdater | null = null
let checking = false
let backgroundTimer: NodeJS.Timeout | undefined
let consecutiveFailures = 0
const regularCheckMs = 4 * 60 * 60 * 1000
const initialRetryMs = 15 * 60 * 1000

function scheduleBackgroundCheck(delay: number): void {
  if (!current().supported || current().checkOnly) return
  clearTimeout(backgroundTimer)
  backgroundTimer = setTimeout(() => void checkForUpdates(), delay)
  backgroundTimer.unref()
}

function scheduleAfterResult(failed: boolean): void {
  consecutiveFailures = failed ? Math.min(consecutiveFailures + 1, 5) : 0
  const delay = failed ? Math.min(regularCheckMs, initialRetryMs * 2 ** (consecutiveFailures - 1)) : regularCheckMs
  scheduleBackgroundCheck(delay)
}

function current(): UpdateStatus {
  if (!status) status = createInitialStatus(app.getVersion(), updateMode())
  return status
}

function broadcast(): void {
  const snapshot = current()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send(IPC.UpdaterStatusChanged, snapshot)
  }
}

function dispatch(event: UpdateEvent): void {
  status = reduceUpdateEvent(current(), event)
  broadcast()
}

function dispatchError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  // 原始错误（含 HTTP 头、堆栈）只留在主进程日志，UI 只展示归类后的友好文案
  console.error('[updater]', message)
  dispatch({ type: 'error', message, code: classifyUpdateError(message) })
}

/**
 * 初始化更新服务：注册事件监听；仅安装版启动后台检查。
 * 不支持的环境只初始化状态（unsupported），不加载 electron-updater 行为。
 */
export function initUpdater(): void {
  if (!current().supported) return

  // 延迟到确认支持后再加载，避免不支持的环境加载更新器产生副作用
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { autoUpdater: updater, NsisUpdater } = require('electron-updater') as typeof import('electron-updater')
  autoUpdater = updater

  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false

  if (current().checkOnly) {
    // 开发环境：使用 dev-app-update.yml 定位更新源，仅手动检查，禁止下载与安装
    autoUpdater.forceDevUpdateConfig = true
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.autoRunAppAfterInstall = false
  } else {
    // 安装版：检测到稳定版本后后台自动下载；下载完成后不打断用户，正常退出时静默安装
    if (updater instanceof NsisUpdater) {
      // 沿用当前安装目录，兼容用户自选的 NSIS 安装位置。
      updater.installDirectory = dirname(app.getPath('exe'))
    }
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.autoRunAppAfterInstall = true
  }

  autoUpdater.on('checking-for-update', () => dispatch({ type: 'checking' }))
  autoUpdater.on('update-available', (info) => dispatch({ type: 'available', version: info.version }))
  autoUpdater.on('update-not-available', () => {
    dispatch({ type: 'not-available' })
    scheduleAfterResult(false)
  })
  autoUpdater.on('download-progress', (progress) => dispatch({ type: 'progress', percent: progress.percent }))
  autoUpdater.on('update-downloaded', ({ version }) => {
    dispatch({ type: 'downloaded', version })
    if (current().state !== 'downloaded' || current().version !== version) return
    clearTimeout(backgroundTimer)
    void fetchReleaseBody(version).then((releaseNotes) => {
      if (!releaseNotes || current().state !== 'downloaded' || current().version !== version) return
      status = { ...current(), releaseNotes }
      broadcast()
    }).catch((error: unknown) => console.warn('[updater] release notes:', error))
  })
  autoUpdater.on('error', (error) => {
    dispatchError(error)
    if (current().state === 'error') scheduleAfterResult(true)
  })

  // 启动后延迟后台检查，不阻塞窗口创建
  scheduleBackgroundCheck(5000)
}

/** 手动 / 后台检查更新；检查或下载进行中时直接返回当前状态 */
export async function checkForUpdates(): Promise<UpdateStatus> {
  const snapshot = current()
  if (!snapshot.supported || !autoUpdater) return snapshot
  if (checking || ['downloading', 'downloaded', 'installing'].includes(snapshot.state)) return snapshot

  clearTimeout(backgroundTimer)
  checking = true
  try {
    // 结果经事件流转；checkForUpdates 自身的 rejection 与 error 事件可能重复，统一由 dispatch 兜底
    const result = await autoUpdater.checkForUpdates()
    // 更新器拒绝在某些安装环境运行时不会发送结果事件。
    if (!result) scheduleBackgroundCheck(regularCheckMs)
  } catch (error) {
    // electron-updater 通常先发出 error 事件，再拒绝同一个检查。
    if (current().state !== 'error') {
      dispatchError(error)
      if (current().state === 'error') scheduleAfterResult(true)
    }
  } finally {
    checking = false
  }
  return current()
}

/**
 * 用户确认「立即重启更新」后调用：静默安装并重启到新版。
 * 仅 downloaded 状态有效；其他状态（含 checkOnly 开发环境）为空操作，防止渲染端误触发。
 */
export function restartAndInstall(confirmed?: UpdateRestartImpact): UpdateRestartImpact | null {
  if (!autoUpdater || current().checkOnly || current().state !== 'downloaded') return null
  const impact = { sessions: activeSessionCount(), transfers: unfinishedTransferCount() }
  if (impact.sessions > 0 || impact.transfers > 0) {
    if (!confirmed || !(confirmed.sessions >= impact.sessions && confirmed.transfers >= impact.transfers)) {
      return impact
    }
  }
  dispatch({ type: 'install-requested' })
  // isSilent=true：按用户安装无需 UAC；isForceRunAfter=true：安装后直接启动新版
  autoUpdater.quitAndInstall(true, true)
  return null
}

/** 注册更新相关 IPC（白名单：状态查询、检查、立即安装、状态订阅） */
export function registerUpdaterIpc(): void {
  ipcMain.handle(IPC.UpdaterGetStatus, () => current())
  ipcMain.handle(IPC.UpdaterOpenRelease, async () => {
    const snapshot = current()
    const url = snapshot.state === 'downloaded' && snapshot.version && releasePage(snapshot.version)
    if (!url) throw new Error('No release page is available')
    await shell.openExternal(url)
  })
  ipcMain.handle(IPC.UpdaterCheck, () => checkForUpdates())
  ipcMain.handle(IPC.UpdaterRestartAndInstall, (_event, confirmed?: UpdateRestartImpact) => restartAndInstall(confirmed))
}
