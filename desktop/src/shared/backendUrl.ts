export function normalizeBackendUrl(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('Escribe la URL base del backend.')
  }

  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('La URL del backend no es válida.')
  }

  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('Usa una URL base HTTP(S), sin credenciales, rutas ni parámetros.')
  }

  return url.origin
}
