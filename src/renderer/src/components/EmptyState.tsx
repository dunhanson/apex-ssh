import { useCallback, useEffect, useMemo, useState, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ChevronRight, Grid2X2, Plus, SquareTerminal, Trash2, X } from 'lucide-react'
import type { HostConfig, RecentEntry } from '@shared/types'
import logoUrl from '@/assets/logo.svg'
import type { HostAction } from '@/components/ConnectionHub'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export interface ConnectionAddress {
  host: string
  username: string
  protocol?: 'ssh' | 'sftp'
}

interface DescriptionTooltipState {
  text: string
  left: number
  top: number
}

interface EmptyStateProps {
  hosts: HostConfig[]
  sessionHostIds: Set<string>
  /** 顶部标签栏没有连接管理入口时，在启动器标题行补充显示。 */
  showConnectionsAction: boolean
  onConnect: (host: HostConfig, protocol?: 'ssh' | 'sftp') => void
  onHostAction: (host: HostConfig, action: HostAction) => void
  onNewConnection: (address?: ConnectionAddress) => void
  onOpenConnections: () => void
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/** 首次启动与空白标签共用的真实连接启动器。 */
export function EmptyState({
  hosts,
  sessionHostIds,
  showConnectionsAction,
  onConnect,
  onHostAction,
  onNewConnection,
  onOpenConnections
}: EmptyStateProps) {
  const { t } = useTranslation()
  const [recents, setRecents] = useState<RecentEntry[]>([])
  const [query, setQuery] = useState('')
  const [protocol, setProtocol] = useState<'ssh' | 'sftp'>('ssh')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyFilter, setHistoryFilter] = useState('')
  const [descriptionTooltip, setDescriptionTooltip] = useState<DescriptionTooltipState | null>(null)

  const refresh = useCallback(() => {
    window.api.recents.list().then(setRecents)
  }, [])

  useEffect(refresh, [refresh])

  const hostById = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts])

  const recentHosts = useMemo(
    () =>
      recents
        .map((entry) => ({ entry, host: hostById.get(entry.hostId) }))
        .filter((item): item is { entry: RecentEntry; host: HostConfig } => !!item.host),
    [hostById, recents]
  )

  const launcherHosts = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return recentHosts.slice(0, 3).map((item) => item.host)
    return hosts
      .filter((host) =>
        [host.label, host.description, host.host, host.username].some((value) =>
          value?.toLowerCase().includes(keyword)
        )
      )
  }, [hosts, query, recentHosts])

  const filteredHistory = useMemo(() => {
    const keyword = historyFilter.trim().toLowerCase()
    if (!keyword) return recents
    return recents.filter((entry) => {
      const host = hostById.get(entry.hostId)
      return [host?.label ?? entry.label, host?.description, host?.host ?? entry.host, host?.username ?? entry.username]
        .some((value) => value?.toLowerCase().includes(keyword))
    })
  }, [historyFilter, hostById, recents])

  const showDescription = (event: SyntheticEvent<HTMLElement>, description?: string) => {
    if (!description) return
    const rect = event.currentTarget.getBoundingClientRect()
    const tooltipWidth = Math.min(360, window.innerWidth - 32)
    setDescriptionTooltip({
      text: description,
      left: Math.max(16, Math.min(rect.left + 28, window.innerWidth - tooltipWidth - 16)),
      top: rect.top - 6
    })
  }

  const hideDescription = () => setDescriptionTooltip(null)

  const connectRecent = (entry: RecentEntry) => {
    hideDescription()
    const host = hostById.get(entry.hostId)
    if (!host) {
      toast.error(t('empty.hostDeleted'))
      return
    }
    onConnect(host, protocol)
  }

  const submitQuery = () => {
    if (launcherHosts[0]) {
      onConnect(launcherHosts[0], protocol)
      return
    }
    const value = query.trim()
    if (!value) return
    const separator = value.lastIndexOf('@')
    onNewConnection({
      protocol,
      username: separator > 0 ? value.slice(0, separator) : '',
      host: separator > 0 ? value.slice(separator + 1) : value
    })
  }

  const removeRecent = async (hostId: string) => {
    hideDescription()
    await window.api.recents.remove(hostId)
    refresh()
  }

  const runHostAction = (host: HostConfig, action: HostAction, closeHistory = false) => {
    hideDescription()
    if (closeHistory) setHistoryOpen(false)
    if (action === 'connect') onConnect(host, protocol)
    else onHostAction(host, action)
  }

  const renderRecentMenu = (host: HostConfig | undefined, hostId: string, closeHistory = false) => {
    const hasSession = !!host && sessionHostIds.has(host.id)
    return (
      <ContextMenuContent>
        {host && (
          <>
            <ContextMenuItem onSelect={() => runHostAction(host, 'connect', closeHistory)}>
              {t('sidebar.menuConnect')}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => runHostAction(host, 'edit', closeHistory)}>
              {t('sidebar.menuEdit')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => runHostAction(host, 'duplicate', closeHistory)}>
              {t('sidebar.menuDuplicate')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => runHostAction(host, 'splitRight', closeHistory)}>
              {t('sidebar.menuSplitRight')}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem onSelect={() => removeRecent(hostId)}>{t('empty.removeRecord')}</ContextMenuItem>
        {host && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={hasSession}
              className="flex items-center gap-4 text-warn data-[highlighted]:text-warn"
              onSelect={() => runHostAction(host, 'delete', closeHistory)}
            >
              <span>{t('empty.deleteHost')}</span>
              {hasSession && (
                <span className="ml-auto text-[10px] text-ghost">{t('sidebar.menuDeleteDisabled')}</span>
              )}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    )
  }

  const clearAll = async () => {
    await window.api.recents.clear()
    setHistoryOpen(false)
    refresh()
    toast.success(t('empty.cleared'))
  }

  return (
    <div className="connection-launcher">
      <div className="launcher-card">
        <div className="launcher-brand-row">
          <div className="launcher-brand">
            <img src={logoUrl} alt="" />
            <strong>APEX</strong><span>SSH</span>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <button
              className="launcher-tool"
              title={t('sidebar.newConnection')}
              aria-label={t('sidebar.newConnection')}
              onClick={() => onNewConnection()}
            >
              <Plus className="size-[15px]" />
            </button>
            {showConnectionsAction && (
              <button
                className="launcher-tool"
                title={t('connections.title')}
                aria-label={t('connections.title')}
                onClick={onOpenConnections}
              >
                <Grid2X2 className="size-[15px]" />
              </button>
            )}
          </div>
        </div>

        <form className="launcher-search" onSubmit={(event) => { event.preventDefault(); submitQuery() }}>
          <Select value={protocol} onValueChange={(value) => setProtocol(value as 'ssh' | 'sftp')}>
            <SelectTrigger className="launcher-protocol" aria-label={t('empty.protocol')}><SelectValue /></SelectTrigger>
            <SelectContent><SelectGroup><SelectItem value="ssh">ssh</SelectItem><SelectItem value="sftp">sftp</SelectItem></SelectGroup></SelectContent>
          </Select>
          <input
            aria-label={t('empty.quickPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('empty.quickPlaceholder')}
            autoFocus
          />
        </form>

        <div className="launcher-suggestions">
          {(!query.trim() || launcherHosts.length > 0) && <div className="launcher-heading">
            <span>
              {query.trim() ? t('empty.matches') : t('empty.recent')}
            </span>
            {query.trim() ? <span>{t('empty.matchCount', { count: launcherHosts.length })}</span> : (
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
              >
                {t('empty.more')}
              </button>
            )}
          </div>}
          <div className="launcher-results">
            {launcherHosts.slice(0, 3).map((host) => (
              <ContextMenu key={host.id}>
                <ContextMenuTrigger asChild>
                  <button
                    className="launcher-host"
                    aria-describedby={host.description ? 'recent-host-description-tooltip' : undefined}
                    onMouseEnter={(event) => showDescription(event, host.description)}
                    onMouseLeave={hideDescription}
                    onFocus={(event) => showDescription(event, host.description)}
                    onBlur={hideDescription}
                    onContextMenu={hideDescription}
                    onClick={() => {
                      hideDescription()
                      onConnect(host, protocol)
                    }}
                  >
                    <span className={`dot ${sessionHostIds.has(host.id) ? 'on' : ''}`} />
                    <span className="launcher-host-label">
                      <span className="block truncate">
                        {host.label || `${host.username}@${host.host}`}
                      </span>
                    </span>
                    <span className="launcher-host-address">
                      {host.username}@{host.host}
                    </span>
                    <ChevronRight className="size-[13px] shrink-0" />
                  </button>
                </ContextMenuTrigger>
                {renderRecentMenu(host, host.id)}
              </ContextMenu>
            ))}
            {launcherHosts.length === 0 && (
              <div className="launcher-hint">
                {query.trim() ? t('empty.directHint') : t('empty.noRecent')}
              </div>
            )}
          </div>
        </div>
      </div>

      <Dialog
        open={historyOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) hideDescription()
          setHistoryOpen(nextOpen)
        }}
      >
        <DialogContent className="w-[520px] max-w-[calc(100vw-48px)]">
          <DialogHeader className="flex flex-row items-center gap-2">
            <SquareTerminal className="size-4 text-dim" strokeWidth={1.5} />
            <DialogTitle>{t('empty.history')}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <Input
              placeholder={t('empty.historyFilter')}
              value={historyFilter}
              onChange={(event) => setHistoryFilter(event.target.value)}
              autoFocus
            />
            <div className="max-h-[320px] overflow-y-auto -mx-1 px-1">
              {filteredHistory.length === 0 ? (
                <div className="py-8 text-center font-sans text-[11px] leading-4 text-ghost">
                  {t('empty.noRecord')}
                </div>
              ) : (
                filteredHistory.map((entry) => {
                  const host = hostById.get(entry.hostId)
                  const name = host?.label || entry.label || `${entry.username}@${entry.host}`
                  const description = host?.description
                  const username = host?.username ?? entry.username
                  const address = host?.host ?? entry.host
                  const port = host?.port ?? entry.port
                  return (
                    <div
                      key={entry.hostId}
                      data-recent-row
                      className="group min-h-12 flex items-center gap-1 px-2 py-2 rounded-sm hover:bg-interaction/[0.03] focus-within:bg-interaction/[0.03]"
                    >
                      <ContextMenu>
                        <ContextMenuTrigger asChild>
                          <button
                            className="flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer outline-none"
                            aria-describedby={description ? 'recent-host-description-tooltip' : undefined}
                            onMouseEnter={(event) => showDescription(event, description)}
                            onMouseLeave={hideDescription}
                            onFocus={(event) => showDescription(event, description)}
                            onBlur={hideDescription}
                            onContextMenu={hideDescription}
                            onClick={() => {
                              setHistoryOpen(false)
                              connectRecent(entry)
                            }}
                          >
                            <div className="flex-1 min-w-0">
                              <div className="font-mono text-[12px] leading-4 text-fg truncate">{name}</div>
                              {description && (
                                <div className="mt-0.5 font-sans text-[11px] leading-4 text-faint truncate">
                                  {description}
                                </div>
                              )}
                            </div>
                            <div className="max-w-[46%] shrink-0 text-right">
                              <div className="font-mono text-[11px] leading-4 text-faint truncate">
                                {username}@{address}:{port}
                              </div>
                              <div className="font-sans text-[11px] leading-4 text-ghost">
                                {formatTime(entry.connectedAt)}
                              </div>
                            </div>
                          </button>
                        </ContextMenuTrigger>
                        {renderRecentMenu(host, entry.hostId, true)}
                      </ContextMenu>
                      <button
                        className="icon-btn !p-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity shrink-0"
                        title={t('empty.removeRecord')}
                        onClick={() => removeRecent(entry.hostId)}
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                  )
                })
              )}
            </div>
            {recents.length > 0 && (
              <button
                className="ml-auto flex items-center gap-1.5 font-sans text-[11px] leading-4 text-faint hover:text-danger transition-colors cursor-pointer"
                onClick={clearAll}
              >
                <Trash2 className="size-3" />
                {t('empty.clearRecent')}
              </button>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
      {descriptionTooltip &&
        createPortal(
          <div
            id="recent-host-description-tooltip"
            role="tooltip"
            className="fixed z-[120] -translate-y-full w-max max-w-[min(360px,calc(100vw-32px))] px-2.5 py-1.5 border border-interaction/[0.14] rounded-sm bg-elevated shadow-[0_8px_28px_rgba(0,0,0,0.55)] pointer-events-none font-sans text-[11px] leading-4 text-body whitespace-normal break-words"
            style={{ left: descriptionTooltip.left, top: descriptionTooltip.top }}
          >
            {descriptionTooltip.text}
          </div>,
          document.body
        )}
    </div>
  )
}
