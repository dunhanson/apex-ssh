import { useTranslation } from 'react-i18next'
import type { HostConfig, JumpHost, KeyEntry, PasswordMeta } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

export interface JumpRow {
  id: string
  value: JumpHost
}

interface JumpHostFieldsProps {
  enabled: boolean
  onEnabled: (value: boolean) => void
  rows: JumpRow[]
  onChange: (rows: JumpRow[]) => void
  hosts: HostConfig[]
  passwords: PasswordMeta[]
  keys: KeyEntry[]
  error: string
}

function Choice({ label, value, options, onChange }: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  const known = options.some((option) => option.value === value)
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label}><SelectValue placeholder={label} /></SelectTrigger>
      <SelectContent><SelectGroup>
        {value && !known && <SelectItem value={value} disabled>{label}</SelectItem>}
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectGroup></SelectContent>
    </Select>
  )
}

export function JumpHostFields({ enabled, onEnabled, rows, onChange, hosts, passwords, keys, error }: JumpHostFieldsProps) {
  const { t } = useTranslation()
  const update = (id: string, value: JumpHost) => {
    onChange(rows.map((row) => row.id === id ? { id, value } : row))
  }
  const move = (index: number, offset: number) => {
    const sorted = [...rows]
    const [row] = sorted.splice(index, 1)
    sorted.splice(index + offset, 0, row)
    onChange(sorted)
  }

  return (
    <section>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <Label htmlFor="nc-jump-enabled">{t('jump.title')}</Label>
          <p className="text-xs text-dim">{t('jump.help')}</p>
        </div>
        <Switch id="nc-jump-enabled" checked={enabled} onCheckedChange={onEnabled} />
      </div>
      {enabled && <div className="mt-4 grid gap-3">
        {rows.map(({ id, value }, index) => {
          const step = t('jump.step', { count: index + 1 })
          return (
            <fieldset key={id} className="grid min-w-0 gap-3 rounded-md border border-border p-3">
              <legend className="px-1 text-sm">{step}</legend>
              <Choice label={t('jump.source', { step })} value={value.type} options={[
                { value: 'saved', label: t('jump.saved') }, { value: 'direct', label: t('jump.direct') }
              ]} onChange={(type) => update(id, type === 'saved'
                ? { type, hostId: '' }
                : { type: 'direct', host: '', port: 22, username: 'root', auth: { type: 'password' } })} />
              {value.type === 'saved' ? (
                <Choice label={t('jump.chooseHost', { step })} value={value.hostId}
                  options={hosts.map((host) => ({ value: host.id, label: host.label || `${host.username}@${host.host}:${host.port}` }))}
                  onChange={(hostId) => update(id, { ...value, hostId })} />
              ) : (
                <>
                  <div className="grid gap-2">
                    <Label htmlFor={`${id}-host`}>{t('jump.address')}</Label>
                    <Input id={`${id}-host`} value={value.host} onChange={(event) => update(id, { ...value, host: event.target.value })} />
                    <Label htmlFor={`${id}-port`}>{t('jump.port')}</Label>
                    <Input id={`${id}-port`} type="number" min={1} max={65535} value={value.port || ''}
                      onChange={(event) => update(id, { ...value, port: Number(event.target.value) })} />
                    <Label htmlFor={`${id}-user`}>{t('jump.user')}</Label>
                    <Input id={`${id}-user`} value={value.username} onChange={(event) => update(id, { ...value, username: event.target.value })} />
                  </div>
                  <Choice label={t('jump.auth', { step })} value={value.auth.type} options={[
                    { value: 'password', label: t('jump.password') }, { value: 'key', label: t('jump.key') }
                  ]} onChange={(type) => update(id, { ...value, auth: type === 'key' ? { type, keyId: '' } : { type: 'password' } })} />
                  {value.auth.type === 'password' ? (
                    <Choice label={t('jump.password')} value={value.auth.passwordId ?? 'interactive'} options={[
                      { value: 'interactive', label: t('jump.interactive') },
                      ...passwords.map((entry) => ({ value: entry.id, label: entry.label }))
                    ]} onChange={(passwordId) => update(id, { ...value, auth: { type: 'password', passwordId: passwordId === 'interactive' ? undefined : passwordId } })} />
                  ) : (
                    <Choice label={t('jump.chooseKey')} value={value.auth.keyId}
                      options={keys.map((entry) => ({ value: entry.id, label: entry.name }))}
                      onChange={(keyId) => update(id, { ...value, auth: { type: 'key', keyId } })} />
                  )}
                </>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" size="sm" aria-label={t('jump.moveUp', { step })}
                  disabled={index === 0} onClick={() => move(index, -1)}>{t('jump.up')}</Button>
                <Button type="button" variant="secondary" size="sm" aria-label={t('jump.moveDown', { step })}
                  disabled={index === rows.length - 1} onClick={() => move(index, 1)}>{t('jump.down')}</Button>
                <Button type="button" variant="ghost" size="sm" aria-label={t('jump.removeStep', { step })}
                  onClick={() => onChange(rows.filter((row) => row.id !== id))}>{t('jump.remove')}</Button>
              </div>
            </fieldset>
          )
        })}
        <Button type="button" variant="secondary" onClick={() => onChange([
          ...rows, { id: crypto.randomUUID(), value: { type: 'saved', hostId: '' } }
        ])}>{t('jump.add')}</Button>
        {error && <p role="status" className="text-xs text-destructive">{error}</p>}
      </div>}
    </section>
  )
}
