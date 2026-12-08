import { chmod, copyFile, mkdir } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const agentDirectory = resolve(desktopDirectory, '../agent')
const destination = resolve(desktopDirectory, 'resources/bin/jremote-agent')

if (process.platform !== 'linux') {
  throw new Error('La compilación integrada del agente solo está configurada para Linux.')
}

const rustc = spawnSync('rustc', ['-vV'], { encoding: 'utf8' })
if (rustc.error) throw rustc.error
if (rustc.status !== 0) throw new Error('No se pudo detectar el target de Rust instalado.')

const target = rustc.stdout.match(/^host:\s*(\S+)$/m)?.[1]
if (!target || !target.includes('linux-gnu')) {
  throw new Error(`El target Rust ${target ?? 'desconocido'} no es un target GNU/Linux compatible.`)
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

const binary = resolve(agentDirectory, 'target', target, 'release/jremote-agent')
await mkdir(dirname(destination), { recursive: true })
await copyFile(binary, destination)
await chmod(destination, 0o755)

const version = spawnSync(destination, ['--version'], { encoding: 'utf8' })
if (version.error) throw version.error
if (version.status !== 0 || !version.stdout.includes('jremote-agent')) {
  throw new Error('El binario Release no pudo ejecutarse para comprobar su versión.')
}

console.log(`Agente ${version.stdout.trim()} listo en resources/bin/jremote-agent (${target}).`)
