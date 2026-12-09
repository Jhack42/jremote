import { useEffect, useRef } from 'react'
import { sileo } from 'sileo'

import { isUsingInsecureRemoteHttp } from '../services/backendApi'

export function useInsecureHttpWarning(): void {
  const shown = useRef(false)

  useEffect(() => {
    if (!isUsingInsecureRemoteHttp() || shown.current) return
    shown.current = true
    sileo.warning({
      title: 'HTTP remoto no cifra las comunicaciones',
      description: 'Úsalo solo en una red de desarrollo confiable.',
      duration: 5500
    })
  }, [])
}
