# JRemote

<p align="center">
  <strong>Remote Desktop & Device Management Platform</strong>
</p>

<p align="center">
  Una plataforma de escritorio remoto diseñada para conectar, administrar y controlar dispositivos desde cualquier lugar.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Status-In%20Development-orange?style=flat-square" alt="Status">
  <img src="https://img.shields.io/badge/Web-Next.js-black?style=flat-square&logo=next.js" alt="Next.js">
  <img src="https://img.shields.io/badge/Desktop-Electron-47848F?style=flat-square&logo=electron" alt="Electron">
  <img src="https://img.shields.io/badge/Backend-Quarkus-4695EB?style=flat-square&logo=quarkus" alt="Quarkus">
  <img src="https://img.shields.io/badge/Agent-Rust-000000?style=flat-square&logo=rust" alt="Rust">
</p>

---

## ¿Qué es JRemote?

**JRemote** es una plataforma de acceso remoto y administración de dispositivos que busca ofrecer una experiencia similar a herramientas como AnyDesk, pero con una arquitectura propia, modular y multiplataforma.

El proyecto nace con el objetivo de desarrollar una solución que permita conectarse a otros equipos, visualizar su escritorio, controlar el ratón y teclado, administrar dispositivos y establecer conexiones remotas de manera segura.

JRemote combina una aplicación web, una aplicación de escritorio y un agente nativo para ofrecer diferentes formas de utilizar la plataforma.

No se trata únicamente de compartir pantalla: busca convertirse en un ecosistema de administración y acceso remoto que pueda evolucionar hacia nuevas funcionalidades, sistemas operativos y modalidades de conexión.

## ¿Por qué nació este proyecto?

El acceso remoto se ha convertido en una herramienta importante para el soporte técnico, la administración de equipos, el trabajo remoto y la asistencia a otras personas.

Sin embargo, muchas soluciones existentes presentan limitaciones relacionadas con la dependencia de servicios externos, las restricciones de uso, la flexibilidad de implementación y el control sobre la infraestructura.

Además, algunas tecnologías de escritorio remoto no ofrecen la misma experiencia en todos los entornos, especialmente cuando se trabaja con Linux, Wayland, GNOME o sesiones bloqueadas.

JRemote nace para explorar y desarrollar una alternativa propia que permita:

- Tener mayor control sobre la infraestructura de acceso remoto.
- Desarrollar una arquitectura independiente y extensible.
- Conectar dispositivos Linux y Windows.
- Aprovechar tecnologías nativas de cada sistema operativo.
- Ofrecer diferentes formas de acceso desde una aplicación web o de escritorio.
- Investigar soluciones para sesiones gráficas, captura de pantalla y control remoto.
- Reducir la dependencia de plataformas propietarias.

El propósito es construir una plataforma que pueda crecer sin depender de una única tecnología de captura, transporte o interfaz.

## Características y bondades

### 1. Acceso desde diferentes plataformas

JRemote está diseñado para ofrecer diferentes formas de acceso:

| Plataforma | Tecnología | Descripción |
|---|---|---|
| Web | Next.js | Acceso desde un navegador. |
| Desktop | Electron | Aplicación instalable para el sistema operativo. |
| Agent | Rust | Componente nativo que interactúa con el equipo remoto. |

La aplicación web permite acceder a JRemote desde un navegador sin tener que instalar el cliente de escritorio.

La aplicación Electron ofrece una experiencia de escritorio integrada con el sistema operativo, mientras que el agente Rust se encarga de las operaciones nativas necesarias para el acceso remoto.

### 2. Aplicación web y aplicación local

Una de las características principales del proyecto es que no está limitado a funcionar exclusivamente desde un navegador.

**JRemote Web**

- Acceso desde navegadores compatibles.
- Interfaz web basada en Next.js.
- Administración de dispositivos.
- Acceso a las funcionalidades disponibles en el servidor.

**JRemote Desktop**

- Aplicación instalable en el equipo.
- Integración con un agente nativo.
- Acceso a funcionalidades del sistema operativo.
- Comunicación directa con los componentes locales de JRemote.

La arquitectura permite desarrollar funcionalidades locales que no dependen de las capacidades de un navegador.

### 3. Funcionamiento local y capacidades offline

JRemote está diseñado para permitir una experiencia de uso local cuando las funcionalidades y los servicios necesarios estén disponibles en el propio equipo.

Por ejemplo:

- Abrir la aplicación de escritorio sin depender de un navegador.
- Ejecutar el agente localmente.
- Comunicarse entre Electron y Rust mediante mecanismos IPC.
- Acceder a configuraciones y recursos locales.
- Preparar funcionalidades que puedan trabajar sin conexión a Internet.

La arquitectura también permite desplegar los componentes del servidor en infraestructura propia.

**Importante:** el funcionamiento offline depende de cada funcionalidad. La administración que requiere el backend, la autenticación remota y las conexiones entre equipos a través de redes externas necesitan que los servicios y la conectividad correspondientes estén disponibles.

El objetivo es evitar que todas las funcionalidades locales dependan obligatoriamente de servicios externos.

### 4. Escritorio remoto en tiempo real

JRemote utiliza WebRTC como tecnología de comunicación en tiempo real para sus conexiones de escritorio remoto.

La arquitectura contempla:

- Transmisión de vídeo.
- Codificación H.264.
- Comunicación mediante DataChannel.
- Control remoto del ratón y teclado.
- Negociación de conexiones entre dispositivos.
- Conexiones directas entre equipos cuando las condiciones de red lo permiten.

El objetivo es minimizar la latencia y aprovechar las capacidades de cada plataforma.

### 5. Arquitectura multiplataforma

El agente está desarrollado en Rust para permitir la implementación de componentes nativos en diferentes sistemas operativos.

La intención es compartir el núcleo de comunicación y lógica del agente, mientras que las funcionalidades específicas de captura, audio y control se implementan utilizando las APIs correspondientes de cada sistema.

Plataformas contempladas:

- Linux.
- Windows.

### 6. Integración con el sistema operativo

JRemote busca aprovechar las capacidades nativas de cada plataforma.

En Linux:

- XDG Desktop Portal.
- PipeWire.
- GNOME.
- Mutter.
- Captura de pantalla.
- Control remoto mediante mecanismos compatibles con Wayland.

En Windows:

- Windows Graphics Capture.
- DXGI Desktop Duplication.
- Windows Input APIs.
- WASAPI para audio.

La disponibilidad de cada funcionalidad depende del sistema operativo, su versión, permisos y entorno gráfico.

### 7. Infraestructura propia

JRemote está diseñado para desplegar sus componentes de servidor en infraestructura propia.

Esto permite tener control sobre:

- Backend.
- Base de datos.
- Autenticación.
- Gestión de dispositivos.
- Señalización de conexiones.
- Configuración de red.
- Servicios de infraestructura.

La arquitectura contempla el uso de PostgreSQL, Quarkus y servicios de infraestructura desplegables mediante Docker.

---

## Arquitectura del proyecto

El repositorio está organizado en cinco componentes principales:

```text
jremote/
│
├── web/                       # Aplicación web - Next.js
│
├── desktop/                   # Aplicación de escritorio - Electron
│
├── backend/                   # Backend - Quarkus
│
├── agent/                     # Agente nativo - Rust
│
└── infrastructure/            # Infraestructura y despliegue
```

### `/web` — Aplicación web

**Tecnología: Next.js + React + TypeScript**

Contiene la interfaz web de JRemote.

Es el punto de acceso para los usuarios que desean utilizar la plataforma desde un navegador.

Responsabilidades:

- Interfaz de usuario.
- Autenticación.
- Panel de administración.
- Gestión de dispositivos.
- Visualización de dispositivos disponibles.
- Gestión de permisos y favoritos.
- Interfaz de conexiones remotas.
- Comunicación con el backend.
- Integración con las funcionalidades de escritorio remoto disponibles.

La aplicación web está separada de Electron para permitir que ambas interfaces evolucionen independientemente.

### `/desktop` — Aplicación de escritorio

**Tecnología: Electron + React + TypeScript**

Contiene la aplicación de escritorio instalable de JRemote.

Su objetivo es proporcionar una experiencia más integrada con el sistema operativo y permitir la ejecución de componentes nativos.

Responsabilidades:

- Interfaz de escritorio.
- Gestión de ventanas.
- Integración con el sistema operativo.
- Comunicación con el agente Rust.
- Inicio y supervisión del agente.
- Gestión de procesos locales.
- Empaquetado e instalación.
- Actualizaciones de la aplicación.

Electron permite distribuir JRemote como una aplicación instalable, incluyendo el ejecutable del agente nativo.

### `/backend` — Servidor principal

**Tecnología: Quarkus + Java**

Contiene la lógica central de la plataforma.

Es responsable de gestionar la comunicación y coordinación entre los diferentes clientes y dispositivos.

Responsabilidades:

- Autenticación y autorización.
- Gestión de usuarios.
- Registro de dispositivos.
- Gestión de credenciales de agentes.
- Gestión de permisos de acceso.
- Favoritos.
- Sesiones de conexión.
- Señalización WebRTC.
- Comunicación mediante WebSocket.
- Gestión de eventos.
- Persistencia de información.

**Base de datos:** PostgreSQL.

El backend coordina las conexiones y la señalización, mientras que WebRTC permite establecer la comunicación de medios entre los dispositivos sin que el backend tenga que retransmitir obligatoriamente todo el vídeo.

### `/agent` — Agente nativo

**Tecnología: Rust**

Es uno de los componentes fundamentales de JRemote.

El agente se ejecuta en el dispositivo que se desea administrar remotamente y permite interactuar con las capacidades nativas del sistema operativo.

Responsabilidades:

- Registro del dispositivo.
- Comunicación con el backend.
- Heartbeat y estado del dispositivo.
- Captura de pantalla.
- Codificación de vídeo.
- Transmisión mediante WebRTC.
- Control remoto del ratón.
- Control remoto del teclado.
- Captura y transmisión de audio.
- Gestión de sesiones.
- Integración con APIs del sistema operativo.

El agente está diseñado para ser multiplataforma, compartiendo la lógica común y separando las implementaciones específicas de cada sistema operativo.

### `/infrastructure` — Infraestructura

Contiene los recursos necesarios para desplegar, configurar y administrar los servicios que forman parte de JRemote.

Responsabilidades:

- Docker.
- Docker Compose.
- Configuración de PostgreSQL.
- Configuración de Nginx.
- Configuración de servicios.
- Variables de entorno de ejemplo.
- Scripts de instalación.
- Scripts de actualización.
- Copias de seguridad.
- Restauración.
- Monitorización.
- Configuración de red.

Esta carpeta permite mantener separada la infraestructura de los componentes de aplicación.

---

## Arquitectura de comunicación

JRemote separa la coordinación de conexiones de la transmisión de medios.

```text
                  JREMOTE
                     |
          +----------+----------+
          |                     |
          v                     v
       WEB CLIENT          DESKTOP CLIENT
       Next.js               Electron
          |                     |
          |                     v
          |                 Rust Agent
          |                     |
          +----------+----------+
                     |
                     v
                QUARKUS
                  BACKEND
                     |
             PostgreSQL
                     |
              Señalización
                     |
                     v
               WEBRTC / P2P
                     |
              +------+------+
              |             |
              v             v
          Dispositivo A  Dispositivo B
```

El backend administra la información y coordina la señalización necesaria para establecer conexiones.

WebRTC se encarga de transportar los medios y los datos de control cuando la conexión directa o mediante los mecanismos de red configurados lo permite.

La arquitectura puede incorporar STUN y TURN para facilitar conexiones entre redes diferentes.

---

## Tecnologías utilizadas

| Área | Tecnología |
|---|---|
| Aplicación web | Next.js |
| Interfaz | React |
| Lenguaje frontend | TypeScript |
| Aplicación de escritorio | Electron |
| Agente nativo | Rust |
| Backend | Quarkus |
| Lenguaje backend | Java |
| Base de datos | PostgreSQL |
| Comunicación en tiempo real | WebRTC |
| Señalización | WebSocket |
| Vídeo | H.264 |
| Captura Linux | PipeWire / XDG Portal |
| Captura Windows | Windows Graphics Capture / DXGI |
| Infraestructura | Docker / Docker Compose |
| Servidor web | Nginx |

---

## Instalación y desarrollo

JRemote se encuentra en desarrollo. Los procedimientos de instalación y compilación pueden cambiar a medida que evoluciona el proyecto.

Cada componente tiene su propio entorno de desarrollo:

| Componente | Herramientas |
|---|---|
| Web | Node.js + pnpm |
| Desktop | Node.js + pnpm + Electron |
| Backend | Java + Gradle |
| Agent | Rust + Cargo |
| Infrastructure | Docker + Docker Compose |

Consulta el README de cada carpeta para conocer sus instrucciones específicas de instalación, configuración y ejecución.

## Estado del proyecto

JRemote se encuentra en desarrollo activo.

El proyecto está evolucionando por etapas, incorporando funcionalidades de administración de dispositivos, captura de pantalla, transmisión en tiempo real, control remoto y empaquetado multiplataforma.

Las funcionalidades pueden tener diferentes niveles de implementación según el sistema operativo y la versión utilizada.

Algunas características están implementadas, mientras que otras continúan en investigación o desarrollo.

## Filosofía del proyecto

JRemote busca construir una plataforma:

- **Multiplataforma:** con soporte para diferentes sistemas operativos.
- **Modular:** componentes independientes y responsabilidades separadas.
- **Extensible:** preparada para incorporar nuevas tecnologías.
- **Eficiente:** aprovechando APIs nativas y comunicación en tiempo real.
- **Autogestionable:** con infraestructura que puede desplegarse de manera propia.
- **Flexible:** accesible desde la web o mediante una aplicación de escritorio.
- **Orientada al usuario:** con una experiencia sencilla para administrar y acceder a dispositivos.

## Contribuciones

JRemote es un proyecto en desarrollo y su arquitectura puede evolucionar.

Las contribuciones, sugerencias, reportes de errores y propuestas de mejora son bienvenidas.

Antes de realizar cambios importantes, se recomienda revisar la estructura del componente correspondiente y mantener la separación de responsabilidades de la arquitectura.

## Licencia

La licencia del proyecto se definirá antes de su distribución pública.

---

<p align="center">
  <strong>JRemote</strong>
  <br>
  Construyendo una nueva forma de conectarse y administrar dispositivos.
</p>
