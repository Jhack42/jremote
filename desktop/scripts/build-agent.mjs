import { chmod, copyFile, mkdir, unlink } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const agentDirectory = resolve(desktopDirectory, '../agent')
const requestedTarget = process.argv[2]
if (requestedTarget && requestedTarget !== '--windows') {
  throw new Error(`Opción de compilación desconocida: ${requestedTarget}`)
}
if (requestedTarget === '--windows' && process.platform !== 'win32') {
  throw new Error(
    'El instalador Windows debe compilarse desde Windows para incluir el agente jremote-agent.exe. Ejecuta pnpm run build:win en PowerShell.'
  )
}

const binaryName = process.platform === 'win32' ? 'jremote-agent.exe' : 'jremote-agent'
const destination = resolve(desktopDirectory, 'resources/bin', binaryName)

if (process.platform !== 'linux' && process.platform !== 'win32') {
  throw new Error(
    `La compilación integrada del agente no está configurada para ${process.platform}.`
  )
}

const rustc = spawnSync('rustc', ['-vV'], { encoding: 'utf8' })
if (rustc.error) throw rustc.error
if (rustc.status !== 0) throw new Error('No se pudo detectar el target de Rust instalado.')

const target = rustc.stdout.match(/^host:\s*(\S+)$/m)?.[1]
const supportedTarget =
  process.platform === 'linux'
    ? target?.includes('linux-gnu')
    : target?.endsWith('-pc-windows-msvc')
if (!target || !supportedTarget) {
  throw new Error(
    `El target Rust ${target ?? 'desconocido'} no es compatible con la plataforma ${process.platform}.`
  )
}

const targetArchitecture = target.startsWith('x86_64-')
  ? 'x64'
  : target.startsWith('aarch64-')
    ? 'arm64'
    : null
if (!targetArchitecture || targetArchitecture !== process.arch) {
  throw new Error(
    `La arquitectura de Electron (${process.arch}) no coincide con el target Rust (${target}).`
  )
}

const build = spawnSync(
  'cargo',
  [
    'build',
    '--release',
    '--target',
    target,
    '--manifest-path',
    resolve(agentDirectory, 'Cargo.toml')
  ],
  { cwd: agentDirectory, stdio: 'inherit' }
)
if (build.error) throw build.error
if (build.status !== 0) throw new Error('Falló la compilación Release de JRemote Agent.')

const binary = resolve(agentDirectory, 'target', target, 'release', binaryName)
await mkdir(dirname(destination), { recursive: true })
await copyFile(binary, destination)
if (process.platform === 'linux') await chmod(destination, 0o755)

const version = spawnSync(destination, ['--version'], { encoding: 'utf8' })
if (version.error) throw version.error
if (version.status !== 0 || !version.stdout.includes('jremote-agent')) {
  throw new Error('El binario Release no pudo ejecutarse para comprobar su versión.')
}

const staleBinary = resolve(
  desktopDirectory,
  'resources/bin',
  process.platform === 'win32' ? 'jremote-agent' : 'jremote-agent.exe'
)
try {
  await unlink(staleBinary)
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

console.log(`Agente ${version.stdout.trim()} listo en resources/bin/${binaryName} (${target}).`)
