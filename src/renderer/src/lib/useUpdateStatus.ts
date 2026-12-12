import { useEffect, useState } from 'react'
import type { UpdateStatus } from '@shared/types'

export function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    let active = true
    let receivedEvent = false
    const off = window.api.updater.onStatusChanged((next) => {
      receivedEvent = true
      setStatus(next)
    })
    void window.api.updater.getStatus().then((next) => {
      if (active && !receivedEvent) setStatus(next)
    })
    return () => {
      active = false
      off()
    }
  }, [])
  return status
}
