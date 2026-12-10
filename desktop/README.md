# JRemote

Aplicación de escritorio de acceso remoto desarrollada con Electron, React, TypeScript y electron-vite.

## Desarrollo

```bash
pnpm install
pnpm dev
```

`pnpm dev` recompila primero el agente Rust integrado para que su protocolo
coincida con el Desktop del workspace. Si ejecutas `electron-vite dev`
directamente, debes correr antes `pnpm run build:agent`.

Validaciones y compilación:

```bash
pnpm typecheck
pnpm lint
pnpm build
```

## Instaladores

En Linux, desde `desktop/`, genera AppImage y DEB con:

```bash
pnpm run build:linux
```

En Windows, abre PowerShell en `desktop/` y ejecuta:

```powershell
pnpm install
pnpm run build:win
```

El comando compila el agente Rust en Release para el target MSVC de la arquitectura actual, lo incluye como `resources/bin/jremote-agent.exe` fuera de `app.asar` y genera el instalador NSIS en `desktop/dist/`. Requiere Rust/Cargo para el target `*-pc-windows-msvc` y Visual Studio Build Tools con la carga de trabajo de C++ para escritorio. El artefacto de Windows debe compilarse en Windows; el script aborta al inicio si se ejecuta en Linux, en vez de empaquetar por error el agente ELF de Linux dentro de la aplicación Windows. No hace falta Wine en la compilación nativa.

## Releases y actualizaciones

`package.json` es la fuente de la versión de JRemote. El workflow [`../.github/workflows/release.yml`](../.github/workflows/release.yml) se activa al publicar una etiqueta `v*`, comprueba que coincida exactamente con la versión de `package.json`, compila en runners nativos de Windows y Linux y crea una única GitHub Release solo si ambos builds pasan. Usa `GITHUB_TOKEN` con permiso de escritura limitado al trabajo de publicación; no requiere tokens personales. Para que el actualizador pueda consultar Releases sin incluir secretos, el repositorio debe ser público. Los comandos locales usan `--publish never`: generan los artefactos y metadatos localmente, pero no publican nada.

Para la primera publicación de la versión actual (`1.0.0`), primero confirma que los cambios del workflow estén en `main`. Desde la raíz del repositorio, verifica la versión y publica la etiqueta:

```bash
git switch main
git pull --ff-only origin main
node -p "require('./desktop/package.json').version"
git tag v1.0.0
git push origin v1.0.0
```

El primer comando debe mostrar `1.0.0`. La etiqueta inicia el workflow; no ejecutes esos comandos hasta que quieras publicar. La Release se crea una sola vez, después de que Windows y Linux hayan generado y validado sus manifiestos y artefactos.

No se requiere configurar `VITE_API_URL` en GitHub Actions para compilar una
release. Cada usuario elige la URL del backend en **Configuración > Conexión**;
Desktop la guarda localmente y la entrega al agente Rust. `VITE_API_URL` puede
usarse opcionalmente como valor inicial en compilaciones locales.

En Windows, el instalador NSIS y `electron-updater` admiten buscar, descargar y aplicar actualizaciones desde una GitHub Release. En Linux, las actualizaciones integradas solo están habilitadas al ejecutar el formato AppImage. El paquete DEB no se actualiza mediante `electron-updater`: descarga la versión nueva e instálala manualmente con el gestor de paquetes. No se configura un repositorio APT.

Desde Linux, `pnpm run build:linux` compila el agente Rust y genera AppImage, DEB y `latest-linux.yml` en `dist/`. Desde Windows, `pnpm run build:win` genera NSIS y `latest.yml`. El workflow compila cada plataforma en su runner nativo; localmente, ejecuta cada build en un sistema nativo de la misma arquitectura que el instalador, ya que el agente Rust no se compila de forma cruzada. No existe un comando `build:all` porque una sola máquina no puede generar correctamente ambos agentes con estos scripts.

En **Configuración > Actualizaciones**, la aplicación empaquetada comprueba actualizaciones al iniciar y permite buscar manualmente, ver la última comprobación, descargar con progreso, posponer y reiniciar para instalar. Una notificación integrada muestra versiones, notas y tamaño cuando están disponibles; posponerla no oculta esa versión de Configuración ni la vuelve a mostrar durante la misma sesión de la aplicación. En desarrollo no se hacen consultas y las comprobaciones se deduplican y limitan a una por minuto.

Antes de reiniciar, JRemote cierra ordenadamente una sesión saliente si la hay y consulta al agente por sesiones entrantes. Si el agente atiende conexiones, solicita confirmación explícita; el cierre del agente usa el protocolo JSON Lines y espera su salida, sin enviar una señal de terminación forzada para aplicar la actualización. Si la actualización no puede iniciarse, JRemote intenta volver a iniciar el agente. La instalación no se inicia automáticamente al cerrar la aplicación.

La aplicación todavía no firma el instalador de Windows. Sin una Release publicada en el repositorio configurado no habrá actualizaciones disponibles.

## Conexión remota

Desktop funciona como cliente independiente de `jremote/web`: usa su propia configuración de backend, cliente HTTP, autenticación, servicios de dispositivos/sesiones y transporte WebRTC. Ambos clientes consumen las mismas APIs, sesiones, señalización y base de datos del backend; Desktop no importa código de `web`.

1. En **Configuración > Conexión**, introduce el origen del backend Quarkus y guárdalo. La URL debe ser HTTP o HTTPS, sin rutas ni parámetros; se conserva en el directorio de datos de Electron. En compilaciones locales, `VITE_API_URL` en `.env` puede proporcionar un valor inicial si no hay una URL guardada.
2. HTTP está permitido si el usuario lo configura explícitamente, pero no cifra el tráfico; Desktop muestra una advertencia para destinos remotos. Usa HTTPS en redes no confiables.
3. Asegúrate de que `AUTH_CORS_ORIGINS` en el backend incluya `jremote://app`; en desarrollo debe permitir también `http://localhost:5173`.
4. Ejecuta `pnpm dev` e inicia sesión. Desktop solicita primero el permiso temporal para recibir conexiones durante esa sesión. Si el agente todavía no está vinculado, aceptar ese permiso inicia el flujo de registro; también puedes posponerlo y volver a abrirlo desde la llave o vincular el agente después desde **Dispositivos > Añadir dispositivo**.
5. Antes de registrar el equipo, Desktop explica el alcance de la vinculación y requiere confirmación explícita. Al confirmar, envía la credencial emitida por el backend al agente Rust mediante el canal IPC protegido; el agente la valida con un heartbeat y la guarda en el almacén seguro del sistema. La credencial no se muestra ni se guarda en el renderer. La vinculación no habilita control para cualquiera: siguen aplicando la cuenta y los permisos del dispositivo. El control de teclado y ratón solo está implementado para el agente Linux; las transferencias de archivos y el portapapeles aún no están disponibles.
6. Al volver a iniciar Desktop, el agente usa la URL guardada y la credencial del almacén seguro para conectarse automáticamente. No se crea otro dispositivo en cada arranque.

La vinculación guarda una credencial permanente para autenticar al agente; el permiso de acceso remoto es independiente y temporal. Al iniciar sesión en Desktop, se solicita autorización para que este equipo pueda recibir conexiones mientras la sesión siga activa. Al cerrar sesión o salir de Desktop, el agente revoca ese permiso y cierra las sesiones entrantes. El backend registra el dispositivo como desconectado al recibir el heartbeat de revocación, o al vencer el plazo de inactividad si Desktop se cierra antes de enviarlo. Al volver a iniciar sesión se vuelve a pedir autorización; la credencial guardada no se elimina.

Después de cada heartbeat aceptado por el backend, Desktop actualiza el estado de los dispositivos para reflejar si el agente está en línea o desconectado.

La autenticación de Desktop usa sus propios endpoints `/api/desktop/auth`. Electron cifra el token y el perfil de la cuenta con `safeStorage` dentro de su directorio de datos; no se guarda el token en `localStorage`. Al abrir la app se muestra la cuenta guardada mientras se valida con el backend. Si no responde, Desktop conserva esa sesión local y vuelve a comprobar cada 10 segundos; al reconectar, valida la sesión y actualiza los dispositivos. Cerrar sesión elimina también el token local y las cookies de autenticación de Electron.

El inicio de sesión es opcional: la aplicación abre en modo local y el acceso a la cuenta está en la barra superior. Al iniciar Desktop, Electron entrega la URL guardada al agente como variable de entorno del proceso. Si aún no hay una credencial vinculada, el agente mantiene activo el descubrimiento LAN y espera a que el usuario registre el dispositivo; el agente no puede crear credenciales por sí solo ni sustituir la autenticación del backend.

El descubrimiento LAN anuncia una identidad Ed25519 firmada por multicast IPv4 (`239.255.42.99:48763`, TTL 1). El agente también envía consultas JSON multicast al iniciar y consultas unicast UDP `48763` a vecinos que ya aparecen en la caché ARP, limitadas a las subredes locales; no recorre todas las IP. Los agentes compatibles responden con un anuncio firmado. El diagnóstico LAN copiado muestra interfaces, destinos ARP consultados y respuestas verificadas. La clave se conserva en el directorio de configuración del agente con permisos de usuario; los anuncios no incluyen credenciales.

En **Dispositivos > Red local**, selecciona **Conectar por LAN** para iniciar una sesión directa, incluso si el backend está apagado o inaccesible. Ambos equipos deben tener JRemote abierto y estar en una red que permita comunicación directa. La señalización usa WebSocket en TCP `48764`; WebRTC transmite la sesión una vez establecida. Configura el firewall para permitir UDP `48763` (descubrimiento) y conexiones TCP entrantes al puerto `48764`. El anfitrión debe aprobar cada solicitud de visualización en su Desktop; el control de teclado y ratón requiere una segunda aprobación explícita. Los permisos se limitan a esa sesión. La identidad de ambos agentes se verifica con la clave Ed25519 anunciada por LAN. Este modo no usa credenciales del backend ni crea una sesión en el servidor.

El backend debe tener creada la tabla `public.auth_sessions`; si falta, aplica manualmente [`../backend/doc/auth_sessions.sql`](../backend/doc/auth_sessions.sql) y reinicia Quarkus. El canal WebRTC recibe audio/vídeo y utiliza los canales `jremote-screen-v1` y `jremote-pointer-v1` del agente. El control remoto se solicita explícitamente y solo se habilita con permiso suficiente y agente Linux.

Para habilitar Google OAuth, registra `AUTH_GOOGLE_DESKTOP_REDIRECT_URI` en la consola de Google con la URI pública del backend terminada en `/api/desktop/auth/google/callback`. Electron maneja el retorno `jremote://app/index.html` y canjea el código OAuth de un solo uso.

El ejemplo HTTP de `.env.example` está pensado para desarrollo local con `pnpm dev`. En versiones empaquetadas, HTTP remoto se admite si el usuario lo configura, pero no protege la conexión y puede impedir el uso de cookies seguras; se recomienda HTTPS.

Para compilar una release no se necesita configurar la variable `VITE_API_URL` en GitHub Actions. El usuario configura el backend desde **Configuración > Conexión** en cada instalación.

Electron carga el renderer empaquetado desde el origen seguro `jremote://app`. Ese origen debe estar permitido tanto en CORS como en la lista de orígenes de señalización del backend. Si se configura `AUTH_CORS_ORIGINS` manualmente, incluye también los orígenes que necesite Web y el origen de Desktop.

La ruta remota por backend sigue requiriendo inicio de sesión y agentes vinculados al backend. El modo LAN no reemplaza ni modifica esa señalización.

## Estructura

- `src/main`: proceso principal de Electron, origen seguro del renderer e IPC de sistema/actualizaciones.
- `src/preload`: API explícita y tipada expuesta al renderer.
- `src/renderer/src/components`: elementos reutilizables de interfaz.
- `src/renderer/src/pages`: Inicio, dispositivos, actividad, favoritos, transferencias, configuración y sesión.
- `src/renderer/src/services`: servicios de dispositivo, conexión, sesión, transferencias, sistema y actualizaciones.
- `src/renderer/src/services/BackendAdapter.ts`: adapta los contratos de Web a la interfaz de Desktop.
- `src/renderer/src/types`: contratos compartidos del cliente.

Electron Updater y la configuración de publicación existentes se mantienen. El proveedor de actualizaciones debe configurarse para un feed de releases real antes de distribuir actualizaciones.
