import { useEffect, useState, type FormEvent } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

import { useTranslation } from 'react-i18next'
import type { TunnelAction, TunnelRule, TunnelState } from '@shared/types'

type TunnelKind = TunnelRule['kind']

export function TunnelPanel({ sessionId, canSave, onSaved }: {
  sessionId: string
  canSave: boolean
  onSaved?: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [rules, setRules] = useState<TunnelState[]>([])
  const [autoStart, setAutoStart] = useState<Set<string>>(new Set())
  const [kind, setKind] = useState<TunnelKind>('local')
  const [port, setPort] = useState('')
  const [target, setTarget] = useState('')
  const [targetPort, setTargetPort] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const validPort = (value: number) => Number.isInteger(value) && value >= 1 && value <= 65535

  useEffect(() => window.api.ssh.onTunnelChanged((event) => {
    if (event.sessionId === sessionId) setRules(event.rules)
  }), [sessionId])

  const invoke = async (action: TunnelAction) => {
    setError('')
    setNotice('')
    try {
      const states = await window.api.ssh.tunnelAction(sessionId, action)
      return states
    } catch (failure) {
      const text = failure instanceof Error ? failure.message.replace(/^.*?Error: /, '') : t('tunnel.error')
      setError(text)
    }
  }

  async function changeOpen(next: boolean) {
    setOpen(next)
    if (!next) return
    const states = await invoke({ type: 'list' })
    if (!states) return
    setRules(states)
    setAutoStart(new Set(states.filter(({ rule }) => rule.autoStart).map(({ rule }) => rule.id)))
  }

  async function add(event: FormEvent) {
    event.preventDefault()
    const listen = Number(port)
    const destination = Number(targetPort)
    if (!validPort(listen) || (kind !== 'dynamic' && (!target.trim() || !validPort(destination)))) {
      setError(t('tunnel.invalid'))
      return
    }
    const base = { id: crypto.randomUUID(), port: listen, autoStart: false }
    const rule: TunnelRule = kind === 'dynamic' ? { ...base, kind }
      : { ...base, kind, target: target.trim(), targetPort: destination }
    if (await invoke({ type: 'add', rule })) setPort('')
  }

  async function save() {
    setSaving(true)
    try {
      if (await invoke({ type: 'save', autoStart: [...autoStart] })) {
        setNotice(t('tunnel.saved'))
        onSaved?.()
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(value) => { void changeOpen(value) }}>
      <DialogTrigger asChild>
        <button type="button" className="icon-btn" title={t('tunnel.title')}>
          <ArrowRightLeft className="size-3.5" aria-hidden="true" />
          <span className="ml-1 font-mono text-[10px]">{t('tunnel.title')}</span>
        </button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[calc(100dvh-32px)] w-[460px] flex-col" aria-describedby="tunnel-help">
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-sm font-semibold">{t('tunnel.title')}</DialogTitle>
          <p id="tunnel-help" className="mt-1 text-xs text-dim">{t('tunnel.help')}</p>
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto">
          <form aria-label={t('tunnel.add')} noValidate onSubmit={add} className="grid gap-3">
            <Select value={kind} onValueChange={(value) => { setKind(value as TunnelKind); setError('') }}>
              <SelectTrigger aria-label={t('tunnel.kind')}><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>{(['local', 'remote', 'dynamic'] as const).map((value) => <SelectItem key={value} value={value}>{t(`tunnel.${value}`)}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
            <div className="grid gap-1.5">
              <Label htmlFor="tunnel-port">{t(kind === 'remote' ? 'tunnel.remotePort' : 'tunnel.localPort')}</Label>
              <Input id="tunnel-port" inputMode="numeric" value={port} onChange={(event) => setPort(event.target.value)} />
            </div>
            {kind !== 'dynamic' && <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,6rem)] gap-2.5">
              <div className="grid gap-1.5"><Label htmlFor="tunnel-target">{t('tunnel.target')}</Label><Input id="tunnel-target" value={target} onChange={(event) => setTarget(event.target.value)} /></div>
              <div className="grid gap-1.5"><Label htmlFor="tunnel-target-port">{t('tunnel.targetPort')}</Label><Input id="tunnel-target-port" inputMode="numeric" value={targetPort} onChange={(event) => setTargetPort(event.target.value)} /></div>
            </div>}
            <p className="text-xs text-dim">{t(kind === 'remote' ? 'tunnel.remoteHint' : 'tunnel.localHint')}</p>
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
            <Button type="submit" variant="secondary">{t('tunnel.add')}</Button>
          </form>
          <ul className="mt-4 grid gap-2">
            {rules.map((state) => {
              const { rule } = state
              const busy = state.status === 'starting' || state.status === 'stopping'
              return <li key={rule.id} aria-label={`${t(`tunnel.${rule.kind}`)} ${rule.port}`} className="grid min-w-0 gap-2 rounded-md border border-border p-3">
                <div className="flex flex-wrap justify-between gap-2 text-sm"><strong>{t(`tunnel.${rule.kind}`)}</strong><span role="status">{t(`tunnel.${state.status}`)}</span></div>
                <p className="break-all text-xs text-dim">127.0.0.1:{rule.port}{rule.kind !== 'dynamic' && ` → ${rule.target}:${rule.targetPort}`}</p>
                {rule.kind === 'remote' && kind !== 'remote' && <p className="text-xs text-dim">{t('tunnel.remoteHint')}</p>}
                {state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="flex items-center gap-2"><Switch checked={autoStart.has(rule.id)} onCheckedChange={(checked) => {
                    setAutoStart((current) => {
                      const next = new Set(current)
                      if (checked) next.add(rule.id)
                      else next.delete(rule.id)
                      return next
                    })
                    setNotice('')
                  }} />{t('tunnel.autoStart')}</Label>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => {
                      void invoke({ type: state.status === 'running' ? 'stop' : 'start', id: rule.id })
                    }}>{t(state.status === 'running' ? 'tunnel.stop' : 'tunnel.start')}</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={busy || state.status === 'running'} onClick={() => {
                      void invoke({ type: 'remove', id: rule.id })
                    }}>{t('tunnel.remove')}</Button>
                  </div>
                </div>
              </li>
            })}
          </ul>
        </DialogBody>
        <DialogFooter className="shrink-0 flex-col">
          {notice && <p role="status" className="mb-2 text-xs text-dim">{notice}</p>}
          <Button type="button" variant="solid" className="w-full" disabled={!canSave || saving} onClick={() => { void save() }}>
            {t(canSave ? 'tunnel.save' : 'tunnel.saveHostFirst')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
