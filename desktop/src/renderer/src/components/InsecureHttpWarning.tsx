import { useEffect, useRef } from 'react'
import { sileo } from 'sileo'

import { isUsingInsecureRemoteHttp } from '../services/backendApi'

export function useInsecureHttpWarning(backendUrl: string): void {
  const shown = useRef(false)

  useEffect(() => {
    if (!isUsingInsecureRemoteHttp() || shown.current) return
    shown.current = true
    sileo.warning({
      title: 'HTTP remoto no cifra las comunicaciones',
      description: 'Úsalo solo en una red confiable; se recomienda HTTPS.',
      duration: 5500
    })
  }, [backendUrl])
}
