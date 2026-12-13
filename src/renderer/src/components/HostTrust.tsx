import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertDialog } from 'radix-ui'
import type { HostIdentity, HostTrustRequest } from '@shared/types'
import { Button } from '@/components/ui/button'
import { SettingsConfirmation } from './SettingsConfirmation'

function Identity({ identity }: { identity: HostIdentity }) {
  const { i18n } = useTranslation()
  const zh = i18n.language.startsWith('zh')
  return <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 mt-4 text-sm wrap-anywhere">
    <dt>{zh ? '主机地址' : 'Host'}</dt><dd>{identity.host}</dd>
    <dt>{zh ? '端口' : 'Port'}</dt><dd>{identity.port}</dd>
    <dt>{zh ? '算法' : 'Algorithm'}</dt><dd>{identity.algorithm}</dd>
    <dt>{zh ? '指纹' : 'Fingerprint'}</dt><dd><code>{identity.fingerprint}</code></dd>
  </dl>
}

export function HostTrustPrompt({ current, respond }: {
  current: HostTrustRequest
  respond: (accepted: boolean) => void
}) {
  const { i18n } = useTranslation()
  const zh = i18n.language.startsWith('zh')
  return <AlertDialog.Root key={current.requestId} open onOpenChange={(open) => { if (!open) respond(false) }}>
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="settings-confirmation-overlay" />
      <AlertDialog.Content className="settings-confirmation">
        <AlertDialog.Title>{current.previous ? (zh ? '主机指纹已变更' : 'Host fingerprint changed') : (zh ? '确认主机身份' : 'Verify host identity')}</AlertDialog.Title>
        <AlertDialog.Description>{current.previous
          ? (zh ? '当前连接已拒绝。请通过可信渠道核实新指纹，再到设置中移除旧记录。' : 'Connection rejected. Verify the new fingerprint through a trusted source, then remove the old record in Settings.')
          : (zh ? '首次连接到此地址。请通过可信渠道核对服务器指纹。' : 'You are connecting to this address for the first time. Check the fingerprint against a trusted source.')}</AlertDialog.Description>
        <Identity identity={current.identity} />
        {current.previous && <p className="wrap-anywhere">{zh ? '原指纹' : 'Previous fingerprint'} <code>{current.previous.fingerprint}</code></p>}
        <div className="settings-confirmation-actions flex-wrap">
          <AlertDialog.Cancel asChild><Button variant="ghost">{current.previous ? (zh ? '关闭' : 'Close') : (zh ? '取消' : 'Cancel')}</Button></AlertDialog.Cancel>
          {!current.previous && <Button variant="solid" onClick={() => respond(true)}>{zh ? '信任并保存' : 'Trust and save'}</Button>}
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>
}

export function HostTrustSettings() {
  const { i18n } = useTranslation()
  const zh = i18n.language.startsWith('zh')
  const [records, setRecords] = useState<HostIdentity[] | null>(null)
  const [selected, setSelected] = useState<HostIdentity | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    void window.api.ssh.listHostTrust().then((items) => { if (active) setRecords(items) }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [])
  const remove = async () => {
    if (!selected || busy) return
    setBusy(true)
    setFailed(false)
    try {
      await window.api.ssh.removeHostTrust(selected)
      setRecords(await window.api.ssh.listHostTrust())
      setSelected(null)
    } catch {
      setFailed(true)
      setSelected(null)
    } finally {
      setBusy(false)
    }
  }
  return <section className="grid gap-3">
    <header className="settings-section-heading">
      <h3 className="settings-section-title">{zh ? '已信任主机' : 'Trusted hosts'}</h3>
      <p className="settings-control-description">{zh ? '信任记录仅保存在本机。移除后，下次连接时需要重新确认。' : 'Trust is stored on this device. Removing it requires verification on the next connection.'}</p>
    </header>
    {failed && <p className="settings-control-description" role="alert">{zh ? '无法读取或更新主机信任记录' : 'Unable to read or update host trust records'}</p>}
    {records?.length === 0 && (
      <div className="grid gap-1 rounded-md border border-line px-3 py-5 text-center" role="status">
        <strong className="text-sm font-semibold">{zh ? '暂无信任记录' : 'No trusted hosts'}</strong>
        <p className="settings-control-description">{zh ? '首次连接并确认主机身份后，记录会出现在这里。' : 'Hosts appear here after you verify their identity on first connection.'}</p>
      </div>
    )}
    {records && records.length > 0 && (
      <ul className="divide-y divide-line rounded-md border border-line" aria-label={zh ? '已信任主机' : 'Trusted hosts'}>
        {records.map((record) => (
          <li className="min-w-0 p-3" key={JSON.stringify([record.host, record.port])}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <div className="grid min-w-0 flex-[1_1_9rem] gap-0.5 wrap-anywhere">
                <strong className="text-sm font-semibold">{record.host}</strong>
                <p className="settings-control-description">{zh ? '端口' : 'Port'} {record.port}</p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => setSelected(record)}
                aria-label={zh ? `移除信任：${record.host}，端口 ${record.port}` : `Remove trust for ${record.host} on port ${record.port}`}>
                {zh ? '移除信任' : 'Remove trust'}
              </Button>
            </div>
            <dl className="mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2.5 gap-y-1 text-xs leading-[18px]">
              <dt className="settings-control-description">{zh ? '算法' : 'Algorithm'}</dt>
              <dd className="wrap-anywhere"><code>{record.algorithm}</code></dd>
              <dt className="settings-control-description">{zh ? '指纹' : 'Fingerprint'}</dt>
              <dd className="wrap-anywhere"><code>{record.fingerprint}</code></dd>
            </dl>
          </li>
        ))}
      </ul>
    )}
    <SettingsConfirmation open={selected !== null} onOpenChange={(open) => { if (!open) setSelected(null) }}
      title={zh ? '移除信任' : 'Remove trust'} description={zh ? `移除 ${selected?.host} 端口 ${selected?.port} 的信任记录。已连接的会话将继续运行。` : `Remove trust for ${selected?.host} on port ${selected?.port}. Active sessions will stay connected.`}
      action={zh ? '移除信任' : 'Remove trust'} busy={busy} onConfirm={() => void remove()} />
  </section>
}
