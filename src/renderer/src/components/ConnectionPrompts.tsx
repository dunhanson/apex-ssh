import { useEffect, useState } from 'react'
import type { HostTrustRequest, KeyboardAuthChallenge } from '@shared/types'
import { HostTrustPrompt } from './HostTrust'
import { AuthenticationDialog } from './KeyboardAuth'

type Prompt = { kind: 'trust'; request: HostTrustRequest } | { kind: 'auth'; request: KeyboardAuthChallenge }

export function ConnectionPrompts() {
  const [queue, setQueue] = useState<Prompt[]>([])
  useEffect(() => {
    const stopTrust = window.api.ssh.onHostTrust((request) => setQueue((current) => [...current, { kind: 'trust', request }]))
    const stopAuth = window.api.ssh.onKeyboardAuth((request) => setQueue((current) => [...current, { kind: 'auth', request }]))
    const stopStatus = window.api.ssh.onStatus(({ sessionId, status }) => {
      if (status !== 'connecting') {
        setQueue((current) => current.filter(({ request }) =>
          ('previous' in request && request.previous) || request.sessionId !== sessionId))
      }
    })
    return () => { stopTrust(); stopAuth(); stopStatus() }
  }, [])
  const current = queue[0]
  if (!current) return null
  const { sessionId, requestId } = current.request
  const close = () => setQueue((items) => items.filter(({ request }) => request.requestId !== requestId))
  if (current.kind === 'trust') {
    return <HostTrustPrompt key={requestId} current={current.request} respond={(accepted) => {
      close()
      if (!current.request.previous) window.api.ssh.answerHostTrust(sessionId, requestId, accepted)
    }} />
  }
  return <AuthenticationDialog key={requestId} request={current.request} onAnswer={(answers) => {
    close()
    window.api.ssh.answerKeyboardAuth(sessionId, requestId, answers)
  }} />
}
