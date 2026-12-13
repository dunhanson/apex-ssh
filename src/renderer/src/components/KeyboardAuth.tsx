import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { KeyboardAuthChallenge } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

export function AuthenticationDialog({ request, onAnswer }: {
  request: KeyboardAuthChallenge
  onAnswer: (answers: string[] | null) => void
}) {
  const { i18n } = useTranslation()
  const zh = i18n.language.startsWith('zh')
  const [answers, setAnswers] = useState(() => request.prompts.map(() => ''))
  return <Dialog open onOpenChange={(open) => { if (!open) onAnswer(null) }}>
    <DialogContent showCloseButton={false} aria-describedby="ssh-keyboard-auth-context" className="w-[512px] max-h-[calc(100dvh-32px)] overflow-auto p-6"
      onInteractOutside={(event) => event.preventDefault()}>
      <DialogTitle className="text-lg">{zh ? '连接验证' : 'Connection verification'}</DialogTitle>
      <div id="ssh-keyboard-auth-context" className="mt-2 text-sm text-faint wrap-anywhere">
        {request.address}
        {request.name && <p className="mt-2 whitespace-pre-wrap">{request.name}</p>}
        {request.instructions && <p className="mt-2 whitespace-pre-wrap">{request.instructions}</p>}
      </div>
      <form onSubmit={(event) => { event.preventDefault(); onAnswer(answers) }}>
        <div className="mt-4 grid gap-3 min-w-0">
          {request.prompts.map(({ prompt, echo }, index) => <label key={index} className="grid gap-1 text-sm wrap-anywhere">
            {prompt || `${zh ? '验证项' : 'Challenge'} ${index + 1}`}
            <Input type={echo ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={answers[index]} onChange={(event) => {
              const value = event.currentTarget.value
              setAnswers((current) => current.map((answer, position) => position === index ? value : answer))
            }} />
          </label>)}
        </div>
        <div className="settings-confirmation-actions flex-wrap">
          <Button type="button" variant="secondary" onClick={() => onAnswer(null)}>{zh ? '取消' : 'Cancel'}</Button>
          <Button type="submit" variant="solid">{zh ? '继续' : 'Continue'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
