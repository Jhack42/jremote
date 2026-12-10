# JRemote Web

Cliente web de JRemote construido con Next.js App Router, React y TypeScript.

## Desarrollo

Desde este directorio:

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

El servidor escucha en todas las interfaces de red. En este equipo estará disponible en `http://localhost:3000` y desde otros equipos de la misma LAN en `http://<IP-LAN-de-este-equipo>:3000` (obtén la IP con `hostname -I`). La IP LAN actual `192.168.1.51` también está permitida para los recursos de desarrollo y HMR; si cambia, actualiza `allowedDevOrigins` en `next.config.ts`. `pnpm run dev --port 3000` también funciona. El comando `pnpm start` de producción usa el mismo bind.

Para revisar tipos, ejecutar `pnpm exec tsc --noEmit`; para lint y build, `pnpm lint` y `pnpm build`.

## Integración backend

Configura `NEXT_PUBLIC_API_URL` con la URL de Quarkus; `application.properties` establece el puerto `9035`. Para desarrollo sólo local puede usarse `http://localhost:9035`.

Para el acceso desde la LAN, configura preferentemente `NEXT_PUBLIC_API_URL=http://<IP-LAN-del-equipo-Quarkus>:9035`. Si se mantiene `localhost`, el cliente web sustituye el host loopback por el host con el que se abrió la web. Quarkus debe permitir el origen exacto del navegador; por ejemplo, inicia el backend de desarrollo con `AUTH_CORS_ORIGINS=http://localhost:3000,http://<IP-LAN-del-equipo>:3000` y `AUTH_FRONTEND_ORIGIN=http://<IP-LAN-del-equipo>:3000,http://localhost:3000`. No uses comodines con cookies. Si no se puede abrir la página, permite los puertos TCP `3000` (web) y `9035` (API) en el firewall y asegúrate de que ambos equipos estén en una red que permita comunicación entre clientes.

La autenticación web consume los endpoints existentes `/api/auth/login`, `/api/auth/check`, `/api/auth/logout`, `/api/auth/register`, `/api/auth/verify-email`, `/api/auth/resend-verification`, `/api/auth/forgot-password`, `/api/auth/validate-reset-token`, `/api/auth/reset-password`, `/api/auth/set-password` y `/api/auth/google/redirect`. Quarkus gestiona la cookie HttpOnly `LUNA_SESSION`; el frontend envía cookies con `credentials: include` y no almacena contraseñas ni JWT. Los enlaces de correo llegan a `/email-redirect` para verificar la cuenta o restablecer la contraseña.

El backend JRemote expone dispositivos en `/api/jremote/devices`, permisos compartidos en `/api/jremote/devices/{publicId}/access` y favoritos en `/api/jremote/favorites`. El frontend usa esos contratos, las cookies existentes y la identidad de sesión; el ID interno solo se solicita para compartir con un destinatario porque todavía no existe un buscador de usuarios.

El alta de un dispositivo muestra su token inicial una sola vez. Cópialo y configúralo en el agente: la interfaz no lo guarda en almacenamiento persistente. Los dispositivos no se pueden eliminar mediante la API actual; la interfaz permite habilitarlos o deshabilitarlos. Las operaciones de gestión se muestran según el permiso del dispositivo y el backend vuelve a validar cada autorización.

Las sesiones remotas usan los endpoints JRemote de Quarkus y señalización WebSocket autenticada. En Linux, el agente captura el monitor de salida de PipeWire y envía Opus estéreo a 48 kHz junto con H.264 por RTP/WebRTC en el mismo PeerConnection; el bitrate de audio configurable está en el `agent.toml` del agente (`audio_bitrate_bps`, 96000–128000; valor inicial 112000). El visor usa el mismo elemento de vídeo para el audio y permite activarlo y ajustar el volumen. La compatibilidad JPEG solo se activa manualmente si H.264 falla, sin cerrar el canal de control. La vista muestra métricas de transporte, decodificación y captura.

El control de ratón (movimiento, botones y scroll) y teclado (pulsaciones, liberaciones y combinaciones) utiliza el DataChannel existente y requiere permiso `CONTROL` o `ADMIN` además de aprobación del diálogo nativo XDG RemoteDesktop en el equipo Ubuntu. Los movimientos usan un segundo DataChannel `jremote-pointer-v1` no fiable y sin retransmisión; botones y teclas siguen en el canal fiable principal. El visor muestra un cursor local predictivo inmediato y confirma posiciones aplicadas por el portal. Al activar el control, Ubuntu puede solicitar autorización de captura para el monitor seleccionado además del permiso de entrada; GNOME puede utilizar una sesión portal independiente para movimiento absoluto. El stream seleccionado define las coordenadas lógicas absolutas, mientras que el streaming WebRTC existente no se reinicia. El teclado se captura al enfocar el visor; los controles de la interfaz no capturan sus teclas. Los permisos `VIEW` permanecen solo de lectura; el backend informa al agente de la autorización y termina sesiones activas cuando cambia, se concede o se revoca un permiso. Transferencias de archivos y portapapeles siguen pendientes.

## WebRTC y capacidades pendientes

La capa `src/services/webrtc` administra la sesión WebRTC y el transporte de señalización validado. Se requiere una sesión autenticada y un agente Rust activo; la vista no genera una transmisión de demostración. Si no se logra inicializar H.264, el motivo se muestra y JPEG requiere la acción explícita **Usar JPEG de compatibilidad**.
