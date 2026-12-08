import { isUsingInsecureRemoteHttp } from '../services/backendApi'

export function InsecureHttpWarning(): React.JSX.Element | null {
  if (!isUsingInsecureRemoteHttp()) return null

  return (
    <aside className="insecure-http-warning" role="alert">
      HTTP remoto no cifra las comunicaciones. Úsalo solo en una red de desarrollo confiable.
    </aside>
  )
}
