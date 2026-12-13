import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type {
  AppSettings,
  CloudSyncConnectionInput,
  CloudSyncState,
  ConflictPolicy,
  DetachedSessionInfo,
  DownloadItem,
  HostConfig,
  HostGroup,
  HostInput,
  RecentEntry,
  RendererApi,
  SessionDataEvent,
  SessionStatusEvent,
  TunnelAction,
  TunnelState,
  KeyboardAuthChallenge,
  HostTrustRequest,
  HostIdentity,
  SftpListResult,
  SshConfigEntry,
  SshExecResult,
  TermSize,
  TransferProgress,
  UpdateStatus,
  UploadItem
} from '@shared/types'
import { IPC } from '@shared/types'

/**
 * 预加载桥：渲染进程不直接碰 Node API，只能通过 window.api 白名单调用 IPC。
 * 事件订阅返回取消订阅函数，供 React useEffect 清理。
 */
const api: RendererApi = {
  ping: () => ipcRenderer.invoke(IPC.Ping),

  hosts: {
    list: () => ipcRenderer.invoke(IPC.HostsList),
    add: (input: HostInput) => ipcRenderer.invoke(IPC.HostsAdd, input),
    delete: (id: string) => ipcRenderer.invoke(IPC.HostsDelete, id),
    update: (id: string, input: HostInput) => ipcRenderer.invoke(IPC.HostsUpdate, id, input),
    exportBackup: (options) => ipcRenderer.invoke(IPC.HostsExport, options),
    importBackup: (options) => ipcRenderer.invoke(IPC.HostsImport, options),
    unlockEncryptedBackup: (password: string) =>
      ipcRenderer.invoke(IPC.HostsImportUnlock, password),
    commitEncryptedBackup: (mode) => ipcRenderer.invoke(IPC.HostsImportCommit, mode),
    cancelEncryptedBackup: () => ipcRenderer.invoke(IPC.HostsImportCancel),
    getBackupStats: () => ipcRenderer.invoke(IPC.HostsBackupStats)
  },

  groups: {
    list: (): Promise<HostGroup[]> => ipcRenderer.invoke(IPC.GroupsList),
    create: (name: string) => ipcRenderer.invoke(IPC.GroupsCreate, name),
    rename: (currentName: string, nextName: string) =>
      ipcRenderer.invoke(IPC.GroupsRename, currentName, nextName),
    delete: (name: string) => ipcRenderer.invoke(IPC.GroupsDelete, name),
    reorder: (names: string[]) => ipcRenderer.invoke(IPC.GroupsReorder, names)
  },

  dialog: {
    pickFile: () => ipcRenderer.invoke(IPC.DialogPickFile),
    pickFiles: () => ipcRenderer.invoke(IPC.DialogPickFiles),
    pickDirectory: () => ipcRenderer.invoke(IPC.DialogPickDirectory)
  },

  ssh: {
    connect: (sessionId: string, host: HostConfig, size: TermSize) =>
      ipcRenderer.invoke(IPC.SshConnect, sessionId, host, size),
    write: (sessionId: string, data: string) => ipcRenderer.send(IPC.SshWrite, sessionId, data),
    resize: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.send(IPC.SshResize, sessionId, cols, rows),
    disconnect: (sessionId: string) => ipcRenderer.send(IPC.SshDisconnect, sessionId),
    exec: (sessionId: string, command: string): Promise<SshExecResult> =>
      ipcRenderer.invoke(IPC.SshExec, sessionId, command),
    onData: (cb) => {
      const listener = (_e: IpcRendererEvent, ev: SessionDataEvent) =>
        // 复制为全新的 Uint8Array，避免 IPC 反序列化的底层 Buffer 视图在 xterm 解析中出现兼容问题
        cb({ sessionId: ev.sessionId, data: new Uint8Array(ev.data) })
      ipcRenderer.on(IPC.SshData, listener)
      return () => ipcRenderer.removeListener(IPC.SshData, listener)
    },
    answerHostTrust: (sessionId, requestId, accepted) => ipcRenderer.send(IPC.SshHostTrustAnswer, sessionId, requestId, accepted),
    listHostTrust: () => ipcRenderer.invoke(IPC.SshHostTrustList),
    removeHostTrust: (identity: HostIdentity) => ipcRenderer.invoke(IPC.SshHostTrustRemove, identity),
    answerKeyboardAuth: (sessionId, requestId, answers) => ipcRenderer.send(IPC.SshKeyboardAuthAnswer, sessionId, requestId, answers),
    onKeyboardAuth: (cb) => {
      const listener = (_e: IpcRendererEvent, request: KeyboardAuthChallenge) => cb(request)
      ipcRenderer.on(IPC.SshKeyboardAuthChallenge, listener)
      return () => ipcRenderer.removeListener(IPC.SshKeyboardAuthChallenge, listener)
    },
    onHostTrust: (cb) => {
      const listener = (_e: IpcRendererEvent, request: HostTrustRequest) => cb(request)
      ipcRenderer.on(IPC.SshHostTrustRequest, listener)
      return () => ipcRenderer.removeListener(IPC.SshHostTrustRequest, listener)
    },
    tunnelAction: (sessionId: string, action: TunnelAction) => ipcRenderer.invoke(IPC.SshTunnelAction, sessionId, action),
    onTunnelChanged: (cb) => {
      const listener = (_e: IpcRendererEvent, ev: { sessionId: string; rules: TunnelState[] }) => cb(ev)
      ipcRenderer.on(IPC.SshTunnelChanged, listener)
      return () => ipcRenderer.removeListener(IPC.SshTunnelChanged, listener)
    },
    onStatus: (cb) => {
      const listener = (_e: IpcRendererEvent, ev: SessionStatusEvent) => cb(ev)
      ipcRenderer.on(IPC.SshStatus, listener)
      return () => ipcRenderer.removeListener(IPC.SshStatus, listener)
    }
  },

  window: {
    minimize: () => ipcRenderer.send(IPC.WindowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.WindowToggleMaximize),
    close: () => ipcRenderer.send(IPC.WindowClose),
    isMaximized: () => ipcRenderer.invoke(IPC.WindowIsMaximized),
    onMaximizedChange: (cb) => {
      const listener = (_e: IpcRendererEvent, maximized: boolean) => cb(maximized)
      ipcRenderer.on(IPC.WindowMaximized, listener)
      return () => ipcRenderer.removeListener(IPC.WindowMaximized, listener)
    },
    openDetached: (sessionId: string, snapshot: string) =>
      ipcRenderer.send(IPC.WindowOpenDetached, sessionId, snapshot)
  },

  session: {
    attach: (sessionId: string): Promise<DetachedSessionInfo | null> =>
      ipcRenderer.invoke(IPC.SessionAttach, sessionId)
  },

  recents: {
    list: (): Promise<RecentEntry[]> => ipcRenderer.invoke(IPC.RecentsList),
    remove: (hostId: string) => ipcRenderer.invoke(IPC.RecentsRemove, hostId),
    clear: () => ipcRenderer.invoke(IPC.RecentsClear)
  },

  sshConfig: {
    list: (): Promise<SshConfigEntry[]> => ipcRenderer.invoke(IPC.SshConfigList)
  },

  sftp: {
    home: (sessionId: string): Promise<string> => ipcRenderer.invoke(IPC.SftpHome, sessionId),
    list: (sessionId: string, path: string): Promise<SftpListResult> =>
      ipcRenderer.invoke(IPC.SftpList, sessionId, path),
    mkdir: (sessionId: string, path: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.SftpMkdir, sessionId, path),
    rename: (sessionId: string, oldPath: string, newPath: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.SftpRename, sessionId, oldPath, newPath),
    remove: (sessionId: string, paths: string[]): Promise<string | null> =>
      ipcRenderer.invoke(IPC.SftpRemove, sessionId, paths),
    upload: (sessionId: string, taskId: string, items: UploadItem[], remoteDir: string) =>
      ipcRenderer.invoke(IPC.SftpUpload, sessionId, taskId, items, remoteDir),
    download: (sessionId: string, taskId: string, items: DownloadItem[], conflict: ConflictPolicy) =>
      ipcRenderer.invoke(IPC.SftpDownload, sessionId, taskId, items, conflict),
    pickDownloadPath: (sessionId: string, suggestedName: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.SftpPickDownload, sessionId, suggestedName),
    pickDownloadDir: (sessionId: string, reuseLast = false): Promise<string | null> =>
      ipcRenderer.invoke(IPC.SftpPickDownloadDir, sessionId, reuseLast),
    pause: (taskId: string) => ipcRenderer.send(IPC.SftpPause, taskId),
    resume: (taskId: string) => ipcRenderer.send(IPC.SftpResume, taskId),
    cancel: (taskId: string) => ipcRenderer.send(IPC.SftpCancel, taskId),
    onProgress: (cb) => {
      const listener = (_e: IpcRendererEvent, ev: TransferProgress) => cb(ev)
      ipcRenderer.on(IPC.SftpProgress, listener)
      return () => ipcRenderer.removeListener(IPC.SftpProgress, listener)
    }
  },

  local: {
    home: (): Promise<string> => ipcRenderer.invoke(IPC.LocalHome),
    list: (path: string): Promise<SftpListResult> => ipcRenderer.invoke(IPC.LocalList, path),
    mkdir: (path: string, name: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.LocalMkdir, path, name),
    open: (path: string): Promise<string | null> => ipcRenderer.invoke(IPC.LocalOpen, path),
    reveal: (path: string): Promise<string | null> => ipcRenderer.invoke(IPC.LocalReveal, path),
    rename: (path: string, name: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.LocalRename, path, name),
    remove: (paths: string[]): Promise<string | null> => ipcRenderer.invoke(IPC.LocalRemove, paths)
  },

  creds: {
    listKeys: () => ipcRenderer.invoke(IPC.CredsListKeys),
    generateKey: (name: string) => ipcRenderer.invoke(IPC.CredsGenerateKey, name),
    importKey: (name: string, sourcePath: string) =>
      ipcRenderer.invoke(IPC.CredsImportKey, name, sourcePath),
    replaceKey: (id: string, sourcePath: string) =>
      ipcRenderer.invoke(IPC.CredsReplaceKey, id, sourcePath),
    renameKey: (id: string, name: string) => ipcRenderer.invoke(IPC.CredsRenameKey, id, name),
    deleteKey: (id: string) => ipcRenderer.invoke(IPC.CredsDeleteKey, id),
    listPasswords: () => ipcRenderer.invoke(IPC.CredsListPasswords),
    addPassword: (label: string, password: string) =>
      ipcRenderer.invoke(IPC.CredsAddPassword, label, password),
    updatePassword: (id: string, label: string, password: string) =>
      ipcRenderer.invoke(IPC.CredsUpdatePassword, id, label, password),
    deletePassword: (id: string) => ipcRenderer.invoke(IPC.CredsDeletePassword, id)
  },

  theme: {
    get: () => ipcRenderer.invoke(IPC.ThemeGet),
    onChanged: (cb) => {
      const listener = (_e: IpcRendererEvent, theme: 'light' | 'dark') => cb(theme)
      ipcRenderer.on(IPC.ThemeChanged, listener)
      return () => ipcRenderer.removeListener(IPC.ThemeChanged, listener)
    }
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.SettingsGet),
    getSystemLanguages: () => ipcRenderer.invoke(IPC.SettingsSystemLanguages),
    set: (patch) => ipcRenderer.invoke(IPC.SettingsSet, patch),
    onChanged: (cb) => {
      const listener = (_e: IpcRendererEvent, settings: AppSettings) => cb(settings)
      ipcRenderer.on(IPC.SettingsChanged, listener)
      return () => ipcRenderer.removeListener(IPC.SettingsChanged, listener)
    }
  },

  updater: {
    openProject: () => ipcRenderer.invoke(IPC.UpdaterOpenProject),
    openRelease: () => ipcRenderer.invoke(IPC.UpdaterOpenRelease),
    getStatus: () => ipcRenderer.invoke(IPC.UpdaterGetStatus),
    check: () => ipcRenderer.invoke(IPC.UpdaterCheck),
    restartAndInstall: (confirmed) => ipcRenderer.invoke(IPC.UpdaterRestartAndInstall, confirmed),
    onStatusChanged: (cb) => {
      const listener = (_e: IpcRendererEvent, status: UpdateStatus) => cb(status)
      ipcRenderer.on(IPC.UpdaterStatusChanged, listener)
      return () => ipcRenderer.removeListener(IPC.UpdaterStatusChanged, listener)
    }
  },

  cloudSync: {
    github: (action) => ipcRenderer.invoke(IPC.GitHubSyncAction, action),
    getState: (type) => ipcRenderer.invoke(IPC.CloudSyncGetState, type),
    getConnection: (type) => ipcRenderer.invoke(IPC.CloudSyncGetConnection, type),
    clearConnection: (type) => ipcRenderer.invoke(IPC.CloudSyncClearConnection, type),
    testConnection: (input: CloudSyncConnectionInput) =>
      ipcRenderer.invoke(IPC.CloudSyncTestConnection, input),
    generateKey: (type) => ipcRenderer.invoke(IPC.CloudSyncGenerateKey, type),
    copyGeneratedKey: (type) => ipcRenderer.invoke(IPC.CloudSyncCopyGeneratedKey, type),
    setKey: (key, type) => ipcRenderer.invoke(IPC.CloudSyncSetKey, key, type),
    setEnabled: (enabled, type) => ipcRenderer.invoke(IPC.CloudSyncSetEnabled, enabled, type),
    syncNow: (type) => ipcRenderer.invoke(IPC.CloudSyncSyncNow, type),
    clearRemote: (type) => ipcRenderer.invoke(IPC.CloudSyncClearRemote, type),
    onStateChanged: (cb) => {
      const listener = (_e: IpcRendererEvent, state: CloudSyncState) => cb(state)
      ipcRenderer.on(IPC.CloudSyncStateChanged, listener)
      return () => ipcRenderer.removeListener(IPC.CloudSyncStateChanged, listener)
    },
    onApplied: (cb) => {
      const listener = () => cb()
      ipcRenderer.on(IPC.CloudSyncApplied, listener)
      return () => ipcRenderer.removeListener(IPC.CloudSyncApplied, listener)
    }
  },

  clipboard: {
    writeText: (text: string) => ipcRenderer.invoke(IPC.ClipboardWriteText, text),
    readText: () => ipcRenderer.invoke(IPC.ClipboardReadText)
  },

  utils: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file)
  }
}

contextBridge.exposeInMainWorld('api', api)
