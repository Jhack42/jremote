/* eslint-disable @typescript-eslint/explicit-function-return-type -- This script is plain JavaScript. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDirectory = resolve(desktopDirectory, 'dist')
const packageJson = JSON.parse(await readFile(resolve(desktopDirectory, 'package.json'), 'utf8'))
const manifestNames = {
  windows: 'latest.yml',
  linux: 'latest-linux.yml'
}

function parseYamlScalar(value) {
  const trimmed = value.trim()
  if (trimmed.startsWith('"')) return JSON.parse(trimmed)
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'")
  }
  return trimmed
}

async function sha512File(filePath) {
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('base64')
}

function parseManifestFiles(contents, manifestPath) {
  const version = contents.match(/^version:\s*(.*?)\s*$/m)?.[1]
  if (!version || parseYamlScalar(version) !== packageJson.version) {
    throw new Error(`${basename(manifestPath)} debe declarar la versión ${packageJson.version}.`)
  }

  const entries = []
  let readingFiles = false
  let currentEntry

  for (const line of contents.split(/\r?\n/)) {
    if (/^files:\s*$/.test(line)) {
      readingFiles = true
      continue
    }
    if (readingFiles && /^[A-Za-z][\w-]*\s*:/.test(line)) {
      readingFiles = false
    }
    if (!readingFiles) continue

    const url = line.match(/^\s*-\s+url:\s*(.*?)\s*$/)
    if (url) {
      currentEntry = { url: parseYamlScalar(url[1]) }
      entries.push(currentEntry)
      continue
    }

    if (!currentEntry) continue
    const sha512 = line.match(/^\s+sha512:\s*(.*?)\s*$/)
    if (sha512) {
      currentEntry.sha512 = parseYamlScalar(sha512[1])
      continue
    }
    const size = line.match(/^\s+size:\s*(\d+)\s*$/)
    if (size) currentEntry.size = Number(size[1])
  }

  if (entries.length === 0) {
    throw new Error(`${basename(manifestPath)} no contiene archivos de release.`)
  }
  return entries
}

async function validateManifest(platform, assetsDirectory) {
  const manifestName = manifestNames[platform]
  if (!manifestName) throw new Error(`Plataforma desconocida: ${platform}`)

  const manifestPath = resolve(assetsDirectory, manifestName)
  const contents = await readFile(manifestPath, 'utf8')
  const entries = parseManifestFiles(contents, manifestPath)
  const assetNames = new Set()

  for (const entry of entries) {
    if (
      !entry.url ||
      entry.url !== basename(entry.url) ||
      /[\\/]/.test(entry.url) ||
      assetNames.has(entry.url)
    ) {
      throw new Error(`Ruta de artefacto inválida en ${manifestName}: ${entry.url}`)
    }
    if (!entry.sha512 || !Number.isSafeInteger(entry.size)) {
      throw new Error(`Hash o tamaño inválido para ${entry.url} en ${manifestName}.`)
    }

    const assetPath = resolve(assetsDirectory, entry.url)
    const assetStat = await stat(assetPath)
    if (!assetStat.isFile() || assetStat.size !== entry.size) {
      throw new Error(`Falta ${entry.url} o su tamaño no coincide con ${manifestName}.`)
    }
    if ((await sha512File(assetPath)) !== entry.sha512) {
      throw new Error(`El hash SHA-512 de ${entry.url} no coincide con ${manifestName}.`)
    }
    assetNames.add(entry.url)
  }

  for (const entry of entries) {
    const blockMapName = `${entry.url}.blockmap`
    try {
      const blockMapStat = await stat(resolve(assetsDirectory, blockMapName))
      if (!blockMapStat.isFile()) {
        throw new Error(`El blockmap no es un archivo regular: ${blockMapName}`)
      }
      assetNames.add(blockMapName)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }

  const lowerNames = [...assetNames].map((name) => name.toLowerCase())
  if (platform === 'windows') {
    if (
      !lowerNames.some((name) => name.endsWith('.exe')) ||
      !lowerNames.some((name) => name.endsWith('.nsis.7z'))
    ) {
      throw new Error('El manifiesto de Windows debe incluir el instalador EXE y el paquete NSIS.')
    }
  } else if (
    !lowerNames.some((name) => name.endsWith('.appimage')) ||
    !lowerNames.some((name) => name.endsWith('.deb'))
  ) {
    throw new Error('El manifiesto Linux debe incluir AppImage y DEB.')
  }

  return { manifestName, assetNames }
}

async function checkTag() {
  const tag = process.env.GITHUB_REF_NAME
  const expectedTag = `v${packageJson.version}`
  if (tag !== expectedTag) {
    throw new Error(`La etiqueta ${tag ?? '(vacía)'} no coincide con ${expectedTag}.`)
  }
  console.log(`Etiqueta ${tag} coincide con desktop/package.json.`)
}

async function stage(platform) {
  const { manifestName, assetNames } = await validateManifest(platform, distDirectory)
  const releaseDirectory = resolve(distDirectory, 'release-assets')
  await rm(releaseDirectory, { recursive: true, force: true })
  await mkdir(releaseDirectory, { recursive: true })

  for (const assetName of assetNames) {
    await copyFile(resolve(distDirectory, assetName), resolve(releaseDirectory, assetName))
  }
  await copyFile(resolve(distDirectory, manifestName), resolve(releaseDirectory, manifestName))
  console.log(`Archivos ${platform} validados y preparados en dist/release-assets.`)
}

async function verifyPlatform(platform) {
  const { manifestName, assetNames } = await validateManifest(platform, distDirectory)
  console.log(
    `${manifestName} y ${assetNames.size} artefactos ${platform} verificados para ${packageJson.version}.`
  )
}

async function checkBundle(directoryArgument) {
  if (!directoryArgument) throw new Error('Indica el directorio con los artefactos descargados.')
  const assetsDirectory = resolve(process.cwd(), directoryArgument)
  const expectedNames = new Set()

  for (const platform of ['windows', 'linux']) {
    const { manifestName, assetNames } = await validateManifest(platform, assetsDirectory)
    expectedNames.add(manifestName)
    for (const assetName of assetNames) {
      if (expectedNames.has(assetName)) {
        throw new Error(`Nombre de artefacto duplicado en los manifiestos: ${assetName}`)
      }
      expectedNames.add(assetName)
    }
  }

  const actualEntries = await readdir(assetsDirectory, { withFileTypes: true })
  const actualNames = new Set()
  for (const entry of actualEntries) {
    if (!entry.isFile()) {
      throw new Error(`El directorio de release contiene un elemento inesperado: ${entry.name}`)
    }
    actualNames.add(entry.name)
  }

  const missing = [...expectedNames].filter((name) => !actualNames.has(name))
  const unexpected = [...actualNames].filter((name) => !expectedNames.has(name))
  if (missing.length || unexpected.length) {
    throw new Error(
      `Archivos de release inconsistentes. Faltan: ${missing.join(', ') || 'ninguno'}; ` +
        `sobran: ${unexpected.join(', ') || 'ninguno'}.`
    )
  }

  console.log(
    `Manifiestos Windows y Linux verificados para ${packageJson.version}; ` +
      `${expectedNames.size} archivos listos para una única Release.`
  )
}

const [command, argument] = process.argv.slice(2)
try {
  if (command === 'check-tag') {
    await checkTag()
  } else if (command === 'verify-platform') {
    await verifyPlatform(argument)
  } else if (command === 'stage') {
    await stage(argument)
  } else if (command === 'check-bundle') {
    await checkBundle(argument)
  } else {
    throw new Error(
      'Uso: release-assets.mjs check-tag | verify-platform <windows|linux> | ' +
        'stage <windows|linux> | check-bundle <directorio>'
    )
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
