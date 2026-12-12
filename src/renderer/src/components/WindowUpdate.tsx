import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Popover } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { localizedReleaseNotes } from '@/lib/release-notes'
import { useUpdateStatus } from '@/lib/useUpdateStatus'
import { UpdateRestartConfirmation, useRestartUpdate } from './UpdateRestartConfirmation'

export function WindowUpdate() {
  const { t, i18n } = useTranslation()
  const status = useUpdateStatus()
  const restart = useRestartUpdate()
  const [open, setOpen] = useState(false)
  const [deferred, setDeferred] = useState<string>()
  const [linkFailed, setLinkFailed] = useState(false)
  if (status?.state === 'installing') {
    return <span className="window-update-state" role="status">{t('settings.updateInstalling')}</span>
  }
  if (status?.state !== 'downloaded' || !status.version) return null

  const version = status.version
  const notes = status.releaseNotes && localizedReleaseNotes(
    status.releaseNotes,
    i18n.resolvedLanguage === 'zh-CN' ? 'zh-CN' : 'en-US'
  )
  return (
    <>
      <Popover.Root open={open && !restart.impact} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <Button type="button" variant="ghost" size="sm" className="app-no-drag window-update-trigger"
            data-deferred={deferred === version}>
            {t('windowUpdate.ready')}
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={6} collisionPadding={12} className="window-update-panel"
            aria-label={t('windowUpdate.details')}>
            <header className="window-update-heading">
              <h2>{t('windowUpdate.ready')}</h2>
              <span>v{version}</span>
            </header>
            <p>{t('windowUpdate.installHint')}</p>
            {notes && (
              <div className="window-update-notes" role="region" aria-label={notes.title} lang={notes.language} tabIndex={0}>
                <h3>{notes.title}</h3>
                {notes.groups.map((group, index) => (
                  <section key={index}>
                    {group.heading && <h4>{group.heading}</h4>}
                    {group.blocks.map((block, blockIndex) => block.type === 'list' ? (
                      <ul key={blockIndex}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</ul>
                    ) : <p key={blockIndex}>{block.text}</p>)}
                  </section>
                ))}
              </div>
            )}
            <button className="window-update-link" type="button" onClick={() => {
              setLinkFailed(false)
              void window.api.updater.openRelease().catch(() => setLinkFailed(true))
            }}>{t('windowUpdate.releaseLink')}</button>
            {linkFailed && <p role="alert">{t('windowUpdate.openFailed')}</p>}
            {restart.failed && <p role="alert">{t('windowUpdate.restartFailed')}</p>}
            <footer className="window-update-actions">
              <Popover.Close asChild>
                <Button type="button" variant="secondary" size="sm" disabled={restart.busy}
                  onClick={() => setDeferred(version)}>{t('windowUpdate.later')}</Button>
              </Popover.Close>
              <Button type="button" variant="solid" size="sm" disabled={restart.busy}
                onClick={() => void restart.restart()}>{t('settings.restartConfirm')}</Button>
            </footer>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <UpdateRestartConfirmation update={restart} />
    </>
  )
}
