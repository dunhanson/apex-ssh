import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, KeyRound, RefreshCw, Trash2, Unplug } from 'lucide-react'
import type { GitHubSyncAction, GitHubSyncView } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { SettingsConfirmation } from '@/components/SettingsConfirmation'

export function GitHubSyncSettings({ view, refresh, busy, setBusy }: {
  view: GitHubSyncView | null
  refresh: (view: GitHubSyncView) => void
  busy: boolean
  setBusy: (busy: boolean) => void
}) {
  const { t, i18n } = useTranslation()
  const text = (zh: string, en: string) => i18n.language.startsWith('zh') ? zh : en
  const [form, setForm] = useState({ owner: view?.connection?.owner ?? '', repository: view?.connection?.repository ?? '', token: '' })
  const [edited, setEdited] = useState(false)
  const [key, setKey] = useState('')
  const [generated, setGenerated] = useState('')
  const [copied, setCopied] = useState(false)
  const [status, setStatus] = useState('')
  const [connectionStatus, setConnectionStatus] = useState('')
  const [asking, setAsking] = useState<'start' | 'clear' | 'rotate' | null>(null)
  const state = view?.state
  const active = view?.active === 'github'
  useEffect(() => {
    if (!edited && view?.connection) {
      setForm({ owner: view.connection.owner, repository: view.connection.repository, token: '' })
    }
  }, [edited, view?.connection?.owner, view?.connection?.repository])
  useEffect(() => () => { void window.api.cloudSync.github({ action: 'discard' }) }, [])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  const run = async (input: GitHubSyncAction) => {
    setAsking(null)
    setBusy(true)
    setStatus('')
    if (input.action === 'test') setConnectionStatus('')
    try {
      const result = await window.api.cloudSync.github(input)
      refresh(result.view)
      if (result.key) {
        setGenerated(result.key)
        setCopied(false)
      }
      if (result.error) {
        if (input.action === 'test') setConnectionStatus(result.error)
        else setStatus(result.error)
        return
      }
      if (input.action === 'test') {
        setEdited(false)
        setForm({ owner: input.owner.trim(), repository: input.repository.trim(), token: '' })
        setConnectionStatus(text('连接成功，仓库可读写。', 'Connected. The repository is writable.'))
      } else if (input.action === 'import') {
        setKey('')
        setStatus(text('同步密钥已校验并保存。', 'Sync key verified and saved.'))
      } else if (input.action === 'copy') {
        setGenerated('')
        setCopied(true)
      } else if (input.action === 'clear') {
        setStatus(text('云端已清空，同步已关闭。', 'Cloud data cleared. Sync is disabled.'))
      } else if (input.action === 'rotate') {
        setStatus(text('密钥已更换，请保存新密钥。', 'Key replaced. Save your new key.'))
      }
    } catch {
      setStatus(t('settings.syncErrorUnknown'))
    } finally {
      setBusy(false)
    }
  }
  const start = () => {
    if (view?.active && !active) setAsking('start')
    else void run({ action: 'start' })
  }
  const update = (field: keyof typeof form, value: string) => {
    setEdited(true)
    setForm({ ...form, [field]: value })
    setStatus('')
    setConnectionStatus('')
  }
  const result = state?.lastResult
  let syncStatus = t('settings.syncNever')
  if (state?.syncing) syncStatus = t('settings.syncSyncing')
  else if (status || state?.message) syncStatus = status || state?.message || syncStatus
  else if (active && !state?.enabled) syncStatus = t('settings.syncDisabled')
  else if (result?.skipped) syncStatus = text('部分记录未同步，请重试。', 'Some records did not sync. Try again.')
  else if (result) syncStatus = result.pushed || result.pulled || result.deleted
    ? text(`同步完成，已同步 ${state?.syncedHostCount ?? 0} 台主机`, `Sync complete. ${state?.syncedHostCount ?? 0} hosts synced.`)
    : text('已是最新', 'Up to date')
  const locked = busy || state?.syncing === true
  const canStart = Boolean(state?.configured && !edited && (!view?.needsKey || state.hasKey))
  const titles = {
    start: text('应用 GitHub 同步', 'Use GitHub sync'),
    clear: t('settings.syncClearConfirmTitle'),
    rotate: text('更换密钥', 'Replace sync key')
  }
  const descriptions = {
    start: text('确认后将停止原同步方式，并与 GitHub 中的记录合并。同一条记录发生冲突时可能采用远端版本。', 'This stops the current sync method and merges records with GitHub. Conflicting records may keep the remote version.'),
    clear: text('将清空该 GitHub 仓库中的 Apex SSH 同步记录并关闭本机同步。Git 历史仍保留旧密文。此操作无法撤销。', 'This clears Apex SSH sync records in GitHub and disables sync on this device. Old encrypted data stays in Git history. This cannot be undone.'),
    rotate: text('将用新密钥重新加密仓库中的同步记录。其他设备需要导入新密钥，Git 历史仍保留旧密文。', 'This re-encrypts the sync records with a new key. Import the new key on other devices. Old encrypted data stays in Git history.')
  }

  return <>
    <section className="settings-section">
      <div className="settings-section-heading">
        <h2 className="settings-section-title">{text('仓库连接', 'Repository connection')}</h2>
        <p className="settings-section-description">{text('使用私有仓库，令牌仅授权该仓库读写。主机和凭证会先加密再上传。', 'Use a private repository and grant the token read and write access only to that repository. Hosts and credentials are encrypted before upload.')}</p>
      </div>
      <form className="flex max-w-[560px] flex-col gap-3" onSubmit={event => {
        event.preventDefault()
        if (!locked) void run({ action: 'test', ...form })
      }}>
        <div className="settings-form-grid">
          <div><Label htmlFor="github-owner">{text('仓库所有者', 'Repository owner')}</Label><Input id="github-owner" value={form.owner} autoComplete="off" disabled={locked} onChange={event => update('owner', event.currentTarget.value)} /></div>
          <div><Label htmlFor="github-repository">{text('仓库名称', 'Repository name')}</Label><Input id="github-repository" value={form.repository} autoComplete="off" disabled={locked} onChange={event => update('repository', event.currentTarget.value)} /></div>
          <div className="settings-form-wide"><Label htmlFor="github-token">{text('访问令牌', 'Access token')}</Label><Input id="github-token" type="password" value={form.token} autoComplete="new-password" placeholder={state?.configured ? text('已保存，留空沿用', 'Saved. Leave blank to keep.') : undefined} disabled={locked} onChange={event => update('token', event.currentTarget.value)} /></div>
        </div>
        <div className="settings-sync-inline-actions"><Button type="submit" variant="secondary" disabled={locked || !form.owner || !form.repository}><Unplug data-icon="inline-start" />{t('settings.syncTestConnection')}</Button></div>
        {connectionStatus && <p className="settings-control-description" role="status">{connectionStatus}</p>}
      </form>
    </section>
    <section className="settings-section">
      <div className="settings-section-heading">
        <h2 className="settings-section-title">{t('settings.syncKeySection')}</h2>
        <p className="settings-section-description">{generated ? text('请复制并保存新密钥。新设备需要用它解密云端记录。', 'Copy and save the new key. Other devices need it to decrypt cloud records.') : text('首次同步会生成密钥。接入已有仓库时，请导入原来的密钥。', 'The first sync generates a key. Import the original key to use an existing sync repository.')}</p>
      </div>
      <div className="settings-sync-key-row max-w-[560px]">
        <Input aria-label={t('settings.syncKeyInput')} autoComplete="off" type={generated ? 'text' : 'password'} value={generated || key} readOnly={Boolean(generated)} placeholder={state?.hasKey ? '****************' : t('settings.syncKeyPlaceholder')} disabled={locked} onChange={event => setKey(event.currentTarget.value)} />
        {generated || copied ? <Button variant="icon" size="icon" disabled={locked || copied} aria-label={t('settings.syncCopyKeyOnce')} onClick={() => void run({ action: 'copy' })}>{copied ? <Check /> : <Copy />}</Button> :
          <div><Button variant="secondary" disabled={locked || edited || !state?.configured || !key.trim()} onClick={() => void run({ action: 'import', key })}><KeyRound data-icon="inline-start" />{text('导入密钥', 'Import key')}</Button></div>}
      </div>
    </section>
    <section className="settings-section">
      <div className="flex max-w-[560px] flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="github-enabled">{t('settings.syncEnable')}</Label>
          <Switch id="github-enabled" checked={Boolean(state?.enabled)} disabled={locked || (!state?.enabled && (!active || !canStart))} onCheckedChange={enabled => enabled ? start() : void run({ action: 'stop' })} />
        </div>
        <div className="sync-status-region">
          <h3>{t('settings.syncStatusHeading')}</h3>
          <div className="sync-status-card" role="status" aria-busy={Boolean(state?.syncing)}>
            <strong><RefreshCw aria-hidden="true" className={state?.syncing ? 'settings-status-spinning' : undefined} />{syncStatus}</strong>
          </div>
        </div>
        <div className="settings-sync-inline-actions">
          <Button variant="secondary" disabled={locked || !canStart} onClick={start}><RefreshCw data-icon="inline-start" />{t('settings.syncNow')}</Button>
          <Button variant="secondary" disabled={locked || edited || !active || !state?.hasKey} onClick={() => setAsking('rotate')}><KeyRound data-icon="inline-start" />{titles.rotate}</Button>
          <Button variant="secondary" disabled={locked || edited || !active || !state?.hasKey} onClick={() => setAsking('clear')}><Trash2 data-icon="inline-start" />{t('settings.syncClearRemote')}</Button>
        </div>
      </div>
    </section>
    {asking && <SettingsConfirmation open onOpenChange={open => { if (!open) setAsking(null) }} title={titles[asking]} description={descriptions[asking]} action={asking === 'start' ? text('应用并同步', 'Apply and sync') : titles[asking]} destructive={asking !== 'start'} busy={locked} onConfirm={() => void run({ action: asking })} />}
  </>
}
