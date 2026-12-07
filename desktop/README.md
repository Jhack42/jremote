# JRemote

Aplicación de escritorio de acceso remoto desarrollada con Electron, React, TypeScript y electron-vite.

## Desarrollo

```bash
pnpm install
pnpm dev
```

Validaciones y compilación:

```bash
pnpm typecheck
pnpm lint
pnpm build
```

## Estado actual

La aplicación ofrece una interfaz de escritorio navegable y un adaptador local **DEMO**. Los IDs de ejemplo (`123456789`, `987654321`, `456123789` y `789456123`) no son equipos reales; usa la contraseña `demo` para recorrer la autenticación y abrir la pantalla de sesión. La pantalla de sesión no recibe ni simula vídeo remoto: no existe aún backend, agente Rust, señalización ni transporte WebRTC.

La información local que expone Electron se limita al nombre del equipo, plataforma y versión de la app. El ID JRemote, la dirección local y la versión del agente permanecen sin definir hasta que se integre el agente nativo.

## Estructura

- `src/main`: proceso principal de Electron e IPC de sistema/actualizaciones.
- `src/preload`: API explícita y tipada expuesta al renderer.
- `src/renderer/src/components`: elementos reutilizables de interfaz.
- `src/renderer/src/pages`: Inicio, dispositivos, actividad, favoritos, transferencias, configuración y sesión.
- `src/renderer/src/services`: servicios de dispositivo, conexión, sesión, transferencias, sistema y actualizaciones.
- `src/renderer/src/services/DemoAdapter.ts`: adaptador local reemplazable por adaptadores de backend.
- `src/renderer/src/types`: contratos compartidos del cliente.

Electron Updater y la configuración de publicación existentes se mantienen. El proveedor de actualizaciones debe configurarse para un feed de releases real antes de distribuir actualizaciones. No se conecta a Quarkus, WebRTC ni Rust hasta que esos componentes existan.
