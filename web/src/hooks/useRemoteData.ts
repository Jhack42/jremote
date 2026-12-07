'use client'

import { useCallback, useEffect, useState } from 'react'
import { getErrorMessage } from '@/services/api-client'

export interface RemoteData<T> {
  data: T | null
  error: string | null
  loading: boolean
  reload: () => void
}

interface SettledRequest<T> {
  load: () => Promise<T>
  requestKey: number
  identityKey: string | null
  data: T | null
  error: string | null
}

export function useRemoteData<T>(
  load: () => Promise<T>,
  enabled = true,
  identityKey: string | null = null
): RemoteData<T> {
  const [result, setResult] = useState<SettledRequest<T> | null>(null)
  const [requestKey, setRequestKey] = useState(0)
  const reload = useCallback(() => setRequestKey((key) => key + 1), [])

  useEffect(() => {
    let active = true
    if (!enabled) return () => { active = false }
    void Promise.resolve()
      .then(load)
      .then((result) => {
        if (active) setResult({ load, requestKey, identityKey, data: result, error: null })
      })
      .catch((cause: unknown) => {
        if (active) setResult({ load, requestKey, identityKey, data: null, error: getErrorMessage(cause) })
      })

    return () => {
      active = false
    }
  }, [enabled, identityKey, load, requestKey])

  const current = result?.load === load &&
    result.requestKey === requestKey &&
    result.identityKey === identityKey
  return {
    data: enabled && current ? result.data : null,
    error: enabled && current ? result.error : null,
    loading: enabled && !current,
    reload
  }
}
