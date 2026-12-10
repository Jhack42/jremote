# JRemote Agent

Agente nativo para Linux y Windows. Vincula un dispositivo ya creado desde JRemote, mantiene su presencia mediante heartbeats y atiende sesiones remotas de visualización y control autorizado. Captura la pantalla principal y la transmite directamente al navegador por WebRTC.

## Contrato del backend verificado

El agente usa estos endpoints:

```http
POST /api/jremote/agent/heartbeat
Authorization: Bearer <credencial>
Content-Type: application/json

{"status":"ONLINE"}
```

También consulta `GET /api/jremote/agent/sessions/pending` y se conecta a
`/api/jremote/signaling/{sessionId}/agent` para la señalización autenticada.
Quarkus valida la sesión y retransmite SDP/control de señalización; no recibe
ni transporta las imágenes.

El backend también admite `BUSY`. Responde con `success`, `devicePublicId`, `status` y `lastSeenAt`. No admite `OFFLINE` en heartbeat; al detener el agente, el backend marca el dispositivo offline cuando vence su umbral de inactividad. La configuración actual del backend usa 90 segundos (`jremote.device.offline-after`) y revisa dispositivos cada 30 segundos. No hay un endpoint que publique un intervalo de heartbeat ni timeout: el agente usa 20 y 10 segundos por defecto, respectivamente, configurables en `agent.toml`.

El agente informa `ONLINE` mientras está disponible y el endpoint también admite
`BUSY` para futuras tareas que ocupen el dispositivo.

401 indica que la credencial falta, es inválida, expiró, fue revocada o el dispositivo está deshabilitado. 401/403 y otros errores 4xx detienen el agente y no se reintentan. Fallos de red, timeout, 429 y errores 5xx usan backoff exponencial acotado.

## Seguridad de la credencial

La vinculación solicita la credencial de forma interactiva, sin mostrarla en el terminal. El agente verifica el formato de 256 bits y envía un heartbeat para validar la credencial antes de almacenarla.

- Windows: almacén de credenciales de Windows mediante el almacén nativo del sistema.
- Linux: Secret Service del usuario (por ejemplo, GNOME Keyring o KDE Wallet).
- Si el almacén seguro no está disponible, la operación falla; el agente nunca guarda el token en el archivo de configuración ni ofrece un fallback en texto plano.
- El archivo de configuración solo contiene URL e intervalos. En Linux se crea con permisos restringidos al usuario.
- Los logs no incluyen el token, cabeceras de autorización ni cuerpos de error del backend.
- La configuración y la entrada del almacén se comparten por cuenta del sistema operativo: ejecuta una instancia vinculada por usuario del sistema.

El token inicial se obtiene al registrar el dispositivo. Para el flujo independiente, cópialo directamente en el prompt de `enroll`; no lo pongas en argumentos de terminal, variables de entorno ni archivos. Desktop realiza el enrolamiento automáticamente al registrar el dispositivo desde la aplicación.

## Linux

Instala Rust 1.85 o posterior, un proveedor Secret Service accesible y las
bibliotecas de captura y GStreamer necesarias. En Debian/Ubuntu:

```bash
sudo apt install clang libclang-dev libegl-dev libgbm-dev libwayland-dev libpipewire-0.3-dev \
  libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev gstreamer1.0-tools \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad \
  gstreamer1.0-plugins-ugly gstreamer1.0-vaapi
```

La captura requiere una sesión gráfica activa. En GNOME Wayland el agente usa
primero la sesión combinada de XDG RemoteDesktop + ScreenCast sobre PipeWire,
para que la autorización persistente, el stream de captura y el control usen
la misma sesión portal. No usa XCap como alternativa silenciosa en Wayland. En
X11 y otras sesiones, prueba primero XCap y usa el portal si la captura falla.
La autorización inicial del portal pide pantalla, teclado y ratón en el mismo
flujo. JRemote mantiene bloqueado el envío de entrada hasta recibir la
autorización de control del backend.

La selección del módulo específico se hace en compilación según `target_os`:
Linux usa `src/capture/linux.rs` para Wayland/PipeWire y el fallback XCap; Windows
usa `src/capture/windows.rs` con XCap y la composición del cursor del sistema.
El administrador y la codificación de frames compartidos permanecen en
`src/capture.rs`.

En Windows, la transmisión usa JPEG sobre el DataChannel. El agente aplica las
preferencias de resolución y FPS que envía el visor; la cadencia inicial es
30 FPS y las dimensiones JPEG se limitan a la resolución seleccionada sin
ampliar pantallas de menor resolución. La captura/compresión puede reducir los
FPS efectivos si el equipo no alcanza la cadencia solicitada. A diferencia de
Linux, Windows aún no usa el encoder H.264/RTP.

Durante una captura portal, la ausencia temporal de frames ya no cierra la
sesión WebRTC. El agente registra los estados del stream PipeWire y los tiempos
sin frames, informa al visor y, tras varios timeouts, intenta reabrir el remote
PipeWire sobre la sesión RemoteDesktop ya autorizada. No crea una sesión nueva
ni solicita permisos adicionales automáticamente. Si GNOME cerró la sesión
portal, el vídeo queda no disponible hasta que exista una sesión autorizada;
la señalización y los canales WebRTC permanecen activos mientras el agente y
la sesión de usuario sigan ejecutándose.

En Linux, los logs distinguen el bloqueo GNOME (`org.gnome.ScreenSaver`), el
modo de energía del monitor (`Mutter DisplayConfig.PowerSaveMode`), la
suspensión/reanudación (`logind PrepareForSleep`) y el cierre de la sesión de
usuario (`logind SessionRemoved`). PipeWire registra cambios entre
`Unconnected`, `Connecting`, `Paused`, `Streaming` y `Error`, además de frames
recibidos y errores. El modo de energía se registra como el valor que anuncia
Mutter; no se usa para inferir por sí solo que el equipo esté suspendido.

El panel **Pasos** del visor recibe eventos versionados (`agent-progress`,
versión 1) por el DataChannel WebRTC existente. El agente informa sus hitos de
señalización con el backend, negociación WebRTC/ICE, sistema operativo,
selección del proveedor `CaptureManager` (XCap o PipeWire), encoder, errores y
recuperaciones de captura, y primer frame enviado. Los eventos previos a la
apertura del canal se conservan temporalmente para mostrarlos con el tiempo
transcurrido del agente; no se registran pulsaciones ni credenciales en estos
eventos. El visor muestra por separado el tipo de candidatos ICE observado en
su par seleccionado: un candidato `host` no demuestra por sí solo que ambos
equipos estén en la misma red local. El indicador LIVE requiere una
PeerConnection conectada y frames recientes confirmados por el visor, además
de un estado de captura sano cuando el agente lo reporta.

El token persistente autoriza restaurar una sesión XDG RemoteDesktop; no concede
un permiso separado para la pantalla de login ni garantiza que Mutter exponga
la pantalla de bloqueo en el stream. La recuperación de PipeWire permite
reanudar la captura si la misma sesión portal sigue autorizada y vuelve a
entregar frames, pero no evita ni reemplaza las protecciones de GNOME. La
captura real de la pantalla bloqueada debe validarse en la máquina destino:
los tests automatizados no bloquean la sesión ni suspenden el equipo.

GNOME Remote Desktop ofrece un modo `--system` de remote login mediante RDP,
separado del servicio de escritorio del usuario. No se conecta al transporte
WebRTC actual ni significa que se desbloquee la sesión local existente. Usarlo
como alternativa requeriría una ruta RDP explícita en JRemote (cliente RDP en
el visor o un proxy/puente); eso cambiaría la negociación, autenticación,
captura y posiblemente el tratamiento de audio/control, y no reutilizaría
directamente el pipeline actual de H.264, Opus y DataChannel. JRemote no habilita
ni configura automáticamente ese servicio.

Cuando la captura no está disponible, el agente envía al visor un inventario
de métodos por el DataChannel existente: estado observado de XDG Portal,
sesión gráfica, bloqueo, suspensión y `grdctl` en `PATH`. La interfaz muestra
Desktop Sharing, Remote Login y Headless como opciones informativas, pero las
mantiene deshabilitadas porque JRemote aún no implementa un cliente ni un
transporte RDP. Si la captura inicial falla, conserva la sesión de
señalización/PeerConnection hasta que el visor cierre el canal, para que el
usuario pueda consultar el diagnóstico sin declarar LIVE ni una transmisión
inexistente; si falla la inicialización, también detiene el worker de audio
del sistema hasta que se cierre la sesión. La presencia de `grdctl` no
confirma que un modo esté configurado; el agente no ejecuta `grdctl status` ni
inspecciona o transmite credenciales. La integración GNOME/Mutter propia
también se marca como no soportada por JRemote: no hay una ruta implementada
que evite las protecciones del compositor. Estos estados no cambian ni
sustituyen el flujo multimedia
WebRTC actual.

RemoteDesktop `version >= 2` permite solicitar `persist_mode = 2` y restaurar
con un `restore_token`. El agente guarda el token únicamente en Secret Service
(GNOME Keyring); nunca lo escribe en `agent.toml`. Cada restauración usa el token
nuevo que devuelve el portal. Si el portal no soporta persistencia, no concede
un token o Secret Service no está disponible, JRemote informa que las próximas
conexiones pueden requerir consentimiento. Aunque la restauración esté
disponible, GNOME puede volver a solicitar autorización si se revoca el permiso,
cambia el monitor o el token deja de ser válido.

Inicia el agente dentro de la sesión gráfica del mismo usuario que ejecuta
PipeWire y mantiene accesible el portal de escritorio. No lo ejecutes como un
servicio de sistema. Para iniciar automáticamente al iniciar sesión, instala el
binario y el launcher de usuario:

```bash
cargo build --release
sudo install -Dm755 target/release/jremote-agent /usr/bin/jremote-agent
install -Dm644 packaging/linux/com.jremote.Agent.desktop \
  "$HOME/.local/share/applications/com.jremote.Agent.desktop"
install -Dm644 packaging/linux/com.jremote.Agent.desktop \
  "$HOME/.config/autostart/com.jremote.Agent.desktop"
```

En un proceso de host, ashpd registra la identidad propia `com.jremote.Agent`
mediante `org.freedesktop.host.portal.Registry`; la entrada `.desktop` instalada
da a GNOME sus metadatos de aplicación. En el entorno de desarrollo auditado,
el agente heredó `SNAP_NAME=code` y
`GIO_LAUNCHED_DESKTOP_FILE=/var/lib/snapd/desktop/applications/code_code.desktop`
de Visual Studio Code. Como el proceso está dentro del sandbox de Snap, ashpd no
intenta reemplazar esa identidad y el portal correctamente muestra VS Code.
Ejecuta la distribución instalada desde su propia entrada/autostart para que
JRemote sea el solicitante. Si el registro de identidad del portal no está
disponible, el agente lo informa y conserva la identidad que detecte el entorno.

Para revocar el token persistente en el equipo remoto, usa **JRemote >
Configuración > Dispositivo > Permisos de pantalla y control**, o ejecuta
`jremote-agent portal revoke` como el usuario de la sesión gráfica. La acción
elimina el token del almacén seguro y cierra las sesiones del portal activas;
una conexión posterior requerirá autorización local de nuevo. Esta revocación
local no deshabilita el agente ni sus heartbeats. La app de escritorio invoca el
comando instalado como el mismo usuario; necesita que `jremote-agent` esté en
`PATH`.

El portal instalado durante la auditoría anunció `ScreenCast v5` y
`RemoteDesktop v2` (`xdg-desktop-portal 1.21.1`,
`xdg-desktop-portal-gnome 50.0`, GNOME Shell 50.1), por lo que expone la API de
persistencia necesaria. Esto confirma compatibilidad de interfaz, no que un
usuario haya concedido persistencia: la restauración tras reiniciar sesión o
equipo requiere validación interactiva en el host correspondiente. Las
solicitudes del diálogo expiran a los 120 segundos.
La selección del proveedor se realiza una vez por sesión remota. En Wayland,
si PipeWire se interrumpe o deja de entregar frames, se reabre el stream dentro
de la autorización existente con backoff acotado; en XCap, los errores siguen
terminando la sesión tras 20 capturas fallidas. PipeWire mantiene solo el buffer
más reciente para evitar acumular retraso y convierte a RGBA fuera del callback
de captura. Los logs informan el estado del stream, los frames y el coste de
copia/conversión; actualmente los frames se copian a RGBA y no se importa
DMA-BUF sin copia.
Desde `agent/`:

```bash
cargo test
cargo build --release
./target/release/jremote-agent enroll --server-url http://localhost:9011
./target/release/jremote-agent run
```

Usa una URL HTTPS en equipos remotos. HTTP solo se permite para `localhost` o direcciones loopback. `enroll` pregunta la credencial sin eco y valida la conexión; `run` inicia heartbeats y consulta sesiones pendientes. En Linux, al aceptar una sesión, el agente prueba los encoders H.264 GStreamer disponibles en este orden: VA-API, NVENC, OpenH264 y x264. Cada candidato debe codificar un frame real antes de seleccionarse. H.264 se envía por RTP sobre el PeerConnection existente; el canal de datos WebRTC conserva el control y se usa para JPEG si no hay encoder compatible.

Los perfiles son Calidad (1080p30, objetivo de hasta 8 Mbps), Equilibrado
(1080p30, hasta 4 Mbps) y Rendimiento (1080p60, hasta 8 Mbps). El perfil
Equilibrado parte de 30 FPS y adapta el bitrate según la estimación de
congestión WebRTC cuando el encoder admite control de tasa; además reduce el
objetivo de captura hasta 15 FPS cuando baja el bitrate estimado. Los nombres
anteriores `smooth` y `economy` siguen aceptándose para clientes antiguos.
El visor actual permite escoger por separado la resolución (360p, 480p, 720p,
900p o 1080p) y la frecuencia (15, 24, 30, 45 o 60 FPS). El agente valida esos
valores y ajusta el encoder existente sin crear otro PeerConnection. En modo
personalizado, el objetivo de bitrate se estima según resolución y FPS; el FPS
seleccionado no se reduce automáticamente por congestión. El visor conserva
estas preferencias en el almacenamiento local del navegador y las reutiliza al
reconectar.

El agente limita a un buffer las colas de entrada y salida del encoder y
descarta buffers antiguos cuando hay presión. El panel distingue espera de
captura, entrega a appsrc, cola, escalado, conversión, codificación H.264,
tiempo total del pipeline y escritura RTP; también muestra FPS recibidos,
decodificados y presentados mediante `requestVideoFrameCallback`, decodificador,
jitter, buffer de jitter, RTT y candidatos ICE. RTT y jitter no son latencia
total de extremo a extremo. PipeWire registra por separado la copia del buffer
y la conversión a RGBA.

El agente prueba cada encoder con una muestra real y comunica el encoder y el
método efectivo de control de tasa. Si VA-API solo admite cuantización constante
(CQP), no anuncia un bitrate objetivo ni afirma que la adaptación de bitrate
esté activa; el visor sigue mostrando el bitrate recibido. En el Intel Iris Xe
probado, `vaapih264enc` codificó una fuente sintética 1080p60, pero el driver
rechazó CBR, VBR, VBR restringido, ICQ y QVBR, por lo que la prueba del agente
seleccionó CQP. Esto no sustituye una medición de extremo a extremo con captura
real y dos equipos.

La captura PipeWire actual solicita buffers RGB/RGBA mapeables por CPU, los
copia a memoria de usuario y los convierte a RGBA. No importa DMA-BUF ni
comparte superficies VA-API sin copia; hacerlo requiere negociar y sincronizar
formatos/modificadores entre PipeWire y el encoder. El uso de GPU se informa
cuando el kernel exporta `gpu_busy_percent`.

`Ctrl+C` y
`SIGTERM` detienen el proceso de forma ordenada.

Para probar manualmente la captura portal en Wayland (puede abrir el diálogo de
autorización y captura un frame local), ejecuta desde `agent/`:

```bash
cargo test captures_a_frame_through_portal_and_pipewire -- --ignored --nocapture
```

La configuración inicial usa STUN público para intentar conectividad directa.
No hay servidor TURN configurado, así que ciertas redes restrictivas pueden
impedir la conexión. En Linux, si H.264 falla, el agente informa el motivo y
mantiene abierto el canal de control; no cambia automáticamente a JPEG. El
visor ofrece **Usar JPEG de compatibilidad** para habilitar ese transporte
manualmente. El control de teclado y ratón requiere permiso `CONTROL` o `ADMIN`,
autorización de RemoteDesktop y la sesión combinada correctamente inicializada.

### Entrada remota: capacidades actuales y límites

El movimiento absoluto viaja por un DataChannel independiente, no ordenado y
sin retransmisiones; el agente conserva la posición más reciente. Botones,
teclas y scroll usan el canal fiable. El scroll agrupa los deltas del navegador
y marca el final del gesto, y el agente también finaliza un gesto pendiente al
cerrar el control.

Las versiones actuales negocian códigos físicos de teclado USB HID y los
traducen a códigos Linux evdev para XDG RemoteDesktop/Mutter. Los clientes y
agentes antiguos continúan usando el formato anterior `keyboard-key`. La
entrada física respeta la distribución configurada en el equipo remoto; no
representa inserción de texto Unicode.

El portal RemoteDesktop ofrece APIs distintas para keycodes, keysyms y
contactos táctiles, pero el agente actualmente solicita solamente teclado y
puntero. No solicita permiso `TOUCHSCREEN` ni ofrece texto Unicode/IME. El
portal tampoco expone al agente remoto el hardware de entrada del navegador.
`navigator.maxTouchPoints` y `PointerEvent.pointerType` permiten detectar
capacidades/eventos táctiles, pero no identificar de forma fiable un touchpad
frente a un ratón. No se debe inferir el hardware del controlador a partir del
equipo remoto.

Los valores por defecto pueden ajustarse en el archivo de configuración del usuario `agent.toml`:

```toml
server_url = "https://jremote.example"
heartbeat_interval_seconds = 20
request_timeout_seconds = 10
```

El intervalo debe ser menor que `jremote.device.offline-after` en el backend. El agente no puede descubrir automáticamente ese valor.

## Windows

Instala Rust 1.85 o posterior desde rustup y abre PowerShell en `agent/`:

```powershell
cargo test
cargo build --release
.\target\release\jremote-agent.exe enroll --server-url https://jremote.example
.\target\release\jremote-agent.exe run
```

Para construir el instalador de Desktop con el agente integrado, instala Rust para `x86_64-pc-windows-msvc`, Visual Studio Build Tools con C++ para escritorio y pnpm. Desde `desktop/`, ejecuta `pnpm run build:win`; el agente se compila automáticamente en Release.

Para desarrollo local puede usarse `http://localhost:9011`. Ejecuta el agente bajo la misma cuenta Windows que realizó `enroll`, ya que la credencial queda en el almacén seguro de esa cuenta. El modo de cursor nativo también requiere que `jremote-agent.exe run` se ejecute dentro de la sesión interactiva del usuario; un servicio aislado en Session 0 no puede mostrar el cursor en ese escritorio.

La captura de Windows usa XCap y dibuja el cursor del sistema mediante la
implementación Win32 de `src/capture/windows.rs`.

## Operación

Vuelve a ejecutar `enroll` si la credencial fue revocada o expiró. El agente detiene los reintentos ante 401/403 para no insistir con una credencial inválida. El agente no registra dispositivos por sí mismo: primero regístralo desde la web, donde se crea la credencial inicial. No se debe ejecutar `enroll` contra producción salvo que se quiera actualizar el heartbeat de ese dispositivo.

Las pruebas usan un servidor HTTP simulado y no crean dispositivos ni credenciales en el backend real.

### Integración Desktop y descubrimiento LAN

Al iniciarse con el subcomando interno `desktop`, Electron proporciona `JREMOTE_BACKEND_URL` usando la URL elegida en **Configuración > Conexión**; el agente no requiere copiar esa URL a `agent.toml`. Para HTTP remoto configurado explícitamente, Electron también establece `JREMOTE_ALLOW_INSECURE_HTTP`; el agente no habilita esa excepción en su modo normal. Si existe una credencial en el almacén seguro, inicia heartbeats y señalización con esa URL. Al registrar un dispositivo en Desktop, Electron envía al agente la credencial emitida por el backend; el agente la valida con un heartbeat y la guarda en el almacén seguro antes de iniciar la conexión persistente.

El agente también crea o carga una identidad Ed25519 local en `lan-identity.pk8`, dentro del directorio de configuración del usuario. En sistemas Unix, el directorio queda con permisos `0700` y la clave con `0600`. El agente anuncia únicamente nombre del equipo, sistema operativo, fingerprint público, versión de protocolo y timestamp; cada anuncio se firma y los anuncios inválidos, alterados o vencidos se descartan.

Los anuncios se envían cada 3 segundos a `239.255.42.99:48763` con TTL 1. Al iniciar, el agente también envía una consulta JSON `jremote-discover` por cada interfaz activa. Además, cada 15 segundos envía la consulta por unicast UDP `48763` a las IP de vecinos que ya aparecen en la caché ARP, limitándose a sus subredes locales; no recorre todas las IP de la subred. Los agentes compatibles responden por unicast con `jremote-here` y su anuncio firmado. Las solicitudes y respuestas válidas se incluyen en el diagnóstico LAN copiado desde Desktop. El equipo debe permitir UDP multicast y tráfico UDP entrante/saliente en ese puerto. Los anuncios con una diferencia de reloj superior a cinco minutos se rechazan.

El descubrimiento continúa si todavía no hay una credencial vinculada; el agente informa el diagnóstico por JSON Lines y espera el enrolamiento de Desktop, sin finalizar el proceso local. La señalización directa de sesiones LAN escucha en TCP `48764` y usa la identidad Ed25519 del agente. Cada nueva conexión debe aprobarse localmente en Desktop; el control de teclado y ratón requiere una aprobación adicional. La autorización se elimina al terminar la sesión. La sesión WebRTC directa no requiere credenciales ni disponibilidad del backend. Configura el firewall para permitir el tráfico UDP `48763` de descubrimiento y conexiones TCP entrantes en `48764`. `run` y las sesiones por backend conservan su flujo existente.
