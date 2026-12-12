import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UpdateRestartImpact } from '@shared/types'
import { SettingsConfirmation } from './SettingsConfirmation'

export function useRestartUpdate() {
  const [impact, setImpact] = useState<UpdateRestartImpact | null>(null)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function restart(confirmed?: UpdateRestartImpact) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setFailed(false)
    try {
      setImpact(await window.api.updater.restartAndInstall(confirmed))
    } catch {
      setImpact(null)
      setFailed(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return { impact, busy, failed, restart, cancel: () => setImpact(null) }
}

export function UpdateRestartConfirmation({ update }: { update: ReturnType<typeof useRestartUpdate> }) {
  const { t } = useTranslation()
  const { impact, busy, restart, cancel } = update
  return (
    <SettingsConfirmation
      open={impact !== null}
      onOpenChange={(open) => { if (!open) cancel() }}
      title={t('settings.restartConfirmTitle')}
      description={t('settings.restartConfirmDesc', { sessions: impact?.sessions ?? 0, transfers: impact?.transfers ?? 0 })}
      action={t('settings.restartConfirm')}
      destructive={false}
      busy={busy}
      onConfirm={() => { if (impact) void restart(impact) }}
    />
  )
}
