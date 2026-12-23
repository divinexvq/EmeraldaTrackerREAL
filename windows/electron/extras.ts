import { app, BrowserWindow, dialog, ipcMain, nativeImage, session, shell } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

// Card Identifier pieces for the Windows app: the shared card index, card pictures for checking
// matches, the ScanJet (WIA) bridge, the label printer's COM port, card photos and eBay photo hosting.

const REPO = 'divinexvq/EmeraldaTrackerREAL'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const dataDir = () => app.getPath('userData')
const cardIndexDir = () => path.join(dataDir(), 'card-index')
const photoDir = () => path.join(dataDir(), 'photos')
const scanTemp = () => path.join(dataDir(), 'scan temp')

// MARK: Card index

async function download(url: string, target: string) {
  const response = await fetch(url, { headers: { 'User-Agent': 'EmeraldaTracker' }, redirect: 'follow', signal: AbortSignal.timeout(300000) })
  if (!response.ok) throw new Error(`The card index download answered ${response.status}.`)
  const buffer = Buffer.from(await response.arrayBuffer())
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(`${target}.tmp`, buffer)
  await fs.rename(`${target}.tmp`, target)
}

async function loadCardIndex(force: boolean, send: (text: string) => void) {
  const dir = cardIndexDir()
  const index = path.join(dir, 'card-index.bin.deflate')
  const catalog = path.join(dir, 'card-catalog.json.deflate')
  const info = path.join(dir, 'card-index.json')
  let stale = force || !existsSync(index) || !existsSync(catalog)
  if (!stale) {
    try {
      const stat = await fs.stat(index)
      if (Date.now() - stat.mtimeMs > 7 * 86400_000) {
        const remote = await fetch(`https://github.com/${REPO}/releases/download/card-index/card-index.json`, { headers: { 'User-Agent': 'EmeraldaTracker' }, signal: AbortSignal.timeout(20000) })
        if (remote.ok) {
          const fresh = (await remote.json()) as { built: string }
          const local = JSON.parse(await fs.readFile(info, 'utf8').catch(() => '{}'))
          stale = fresh.built !== local.built
          if (!stale) await fs.utimes(index, new Date(), new Date())
        }
      }
    } catch {}
  }
  if (stale) {
    send('Downloading the card index (about 12 MB)…')
    const base = `https://github.com/${REPO}/releases/download/card-index`
    await download(`${base}/card-index.json`, info)
    await download(`${base}/card-catalog.json.deflate`, catalog)
    await download(`${base}/card-index.bin.deflate`, index)
  }
  const [indexBytes, catalogBytes, infoText] = await Promise.all([fs.readFile(index), fs.readFile(catalog), fs.readFile(info, 'utf8').catch(() => '{}')])
  return {
    index: new Uint8Array(inflateRawSync(indexBytes)),
    catalog: inflateRawSync(catalogBytes).toString('utf8'),
    info: JSON.parse(infoText)
  }
}

// MARK: Pictures

const pictureCache = new Map<string, string>()

async function fetchImage(url: string): Promise<string> {
  const hit = pictureCache.get(url)
  if (hit) return hit
  if (!/^https:\/\//i.test(url)) throw new Error('Only https pictures.')
  const response = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.tcgplayer.com/' }, signal: AbortSignal.timeout(20000) })
  if (!response.ok) throw new Error(`Picture answered ${response.status}`)
  const type = response.headers.get('content-type') ?? 'image/jpeg'
  const data = `data:${type};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`
  pictureCache.set(url, data)
  if (pictureCache.size > 400) pictureCache.delete(pictureCache.keys().next().value!)
  return data
}

async function readImageFile(file: string): Promise<string> {
  const ext = path.extname(file).toLowerCase()
  const type = ext === '.png' ? 'image/png' : ext === '.bmp' ? 'image/bmp' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
  return `data:${type};base64,${(await fs.readFile(file)).toString('base64')}`
}

function safeStem(text: string) {
  return text.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'card'
}

async function uniquePath(dir: string, stem: string, ext: string) {
  let candidate = path.join(dir, `${stem}${ext}`)
  for (let k = 2; existsSync(candidate); k++) candidate = path.join(dir, `${stem} (${k})${ext}`)
  return candidate
}

/** Keeps a picture of a card (a photo or a scan) so an eBay listing can use it later. */
async function savePhoto(dataURL: string, stem: string): Promise<string> {
  const match = /^data:image\/(\w+);base64,(.*)$/s.exec(dataURL)
  if (!match) throw new Error('Not a picture.')
  await fs.mkdir(photoDir(), { recursive: true })
  const ext = match[1] === 'png' ? '.png' : '.jpg'
  const file = await uniquePath(photoDir(), safeStem(stem), ext)
  await fs.writeFile(file, Buffer.from(match[2], 'base64'))
  return file
}

/** Saves a picture (data URL) into a folder under a card's name. */
async function saveImageTo(dataURL: string, dir: string, stem: string): Promise<string> {
  const match = /^data:image\/(\w+);base64,(.*)$/s.exec(dataURL)
  if (!match) throw new Error('Not a picture.')
  await fs.mkdir(dir, { recursive: true })
  const file = await uniquePath(dir, safeStem(stem), match[1] === 'png' ? '.png' : '.jpg')
  await fs.writeFile(file, Buffer.from(match[2], 'base64'))
  return file
}

/** An exact copy of a scanned page, named after the card, like the Card Identifier saves it. */
async function copyScan(source: string, dir: string, stem: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true })
  const target = await uniquePath(dir, safeStem(stem), path.extname(source) || '.jpg')
  await fs.copyFile(source, target)
  return target
}

// MARK: ScanJet through Windows Image Acquisition (the Card Identifier's wia-bridge.ps1)

function bridgePath() {
  const packaged = path.join(process.resourcesPath ?? '', 'wia-bridge.ps1')
  return existsSync(packaged) ? packaged : path.join(__dirname, '..', 'resources', 'wia-bridge.ps1')
}

function powershell(args: string[]) {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return spawn(existsSync(exe) ? exe : 'powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', bridgePath(), ...args], {
    windowsHide: true,
    env: { ...process.env, TEMP: scanTemp(), TMP: scanTemp() }
  })
}

async function listScanners(): Promise<{ id: string; name: string }[]> {
  if (process.platform !== 'win32') return []
  await fs.mkdir(scanTemp(), { recursive: true })
  return new Promise((resolve, reject) => {
    const child = powershell(['-Mode', 'list'])
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', () => {
      const found: { id: string; name: string }[] = []
      let fail: string | undefined
      for (const line of out.split(/\r?\n/)) {
        const parts = line.split('\t')
        if (parts[0] === 'SCANNER' && parts.length >= 3) found.push({ id: parts[1], name: parts[2] })
        if (parts[0] === 'ERROR') fail = parts[1]
      }
      if (fail) reject(new Error(fail))
      else if (!found.length && err.trim()) reject(new Error('Windows scanning failed: ' + err.trim().split(/\r?\n/).pop()))
      else resolve(found)
    })
  })
}

let scanning: ReturnType<typeof powershell> | null = null
const stopFile = () => path.join(scanTemp(), 'stop-scan')

/** Finishes the page being scanned, then stops: ending the helper mid-page can leave the scanner locked as "busy". */
async function stopScan() {
  const child = scanning
  if (!child) return
  await fs.writeFile(stopFile(), '').catch(() => undefined)
  setTimeout(() => { if (scanning === child) child.kill() }, 20000)
}

// Never leave a helper holding the scanner when the app closes or restarts for an update.
process.on('exit', () => { scanning?.kill() })

async function scan(send: (channel: string, payload: unknown) => void, options: { device: string; dpi: number; duplex: boolean }) {
  if (scanning) throw new Error('A scan is already running.')
  await fs.mkdir(scanTemp(), { recursive: true })
  await fs.rm(stopFile(), { force: true })
  const child = powershell(['-Mode', 'scan', '-Device', options.device, '-Dpi', String(options.dpi), '-Gray', '0', '-Duplex', options.duplex ? '1' : '0', '-Size', 'A4', '-OutDir', scanTemp(), '-StopFile', stopFile()])
  scanning = child
  let buffer = ''
  let pages = 0
  let fail: string | undefined
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let at
    while ((at = buffer.indexOf('\n')) >= 0) {
      const parts = buffer.slice(0, at).replace(/\r$/, '').split('\t')
      buffer = buffer.slice(at + 1)
      if (parts[0] === 'PAGE' && parts[1] && existsSync(parts[1])) {
        pages++
        readImageFile(parts[1]).then((dataURL) => send('scanPage', { path: parts[1], dataURL })).catch(() => undefined)
      } else if (parts[0] === 'ERROR') fail = parts[1]
    }
  })
  return new Promise<{ pages: number; error?: string }>((resolve) => {
    child.on('close', () => {
      scanning = null
      resolve({ pages, error: fail ? (pages ? `${fail} (${pages} pages were scanned before this.)` : fail) : undefined })
    })
  })
}

// MARK: eBay photos, hosted by the user's own Cloudflare server (sync-server/worker.js)

const hostedFile = () => path.join(dataDir(), 'hosted_photos.json')
/** The server deletes photos after 90 days, so a link is only reused while it has plenty of time left. */
const REUSE_FOR = 60 * 86400_000

export interface PhotoHost { address: string; key: string }

/** Errors starting "stop:" won't be fixed by trying again shortly. */
async function uploadPhoto(file: string, host: PhotoHost): Promise<string> {
  const stat = await fs.stat(file)
  const key = `${host.address}|${path.resolve(file)}|${stat.size}|${Math.floor(stat.mtimeMs / 1000)}`
  const done: Record<string, { url: string; at: number }> = JSON.parse(await fs.readFile(hostedFile(), 'utf8').catch(() => '{}'))
  if (done[key] && Date.now() - done[key].at < REUSE_FOR) return done[key].url
  let image = nativeImage.createFromPath(file)
  if (image.isEmpty()) throw new Error(`Couldn't open ${path.basename(file)}`)
  const size = image.getSize()
  if (Math.max(size.width, size.height) > 1600) {
    image = size.width >= size.height ? image.resize({ width: 1600, quality: 'best' }) : image.resize({ height: 1600, quality: 'best' })
  }
  const jpeg = image.toJPEG(88)
  let last = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2000 * attempt))
    let status = 0
    let answer: { url?: string; error?: string } = {}
    try {
      const response = await fetch(`${host.address}/v1/photos`, { method: 'POST', body: new Uint8Array(jpeg), headers: { Authorization: `Bearer ${host.key}`, 'Content-Type': 'image/jpeg' }, signal: AbortSignal.timeout(60000) })
      status = response.status
      answer = await response.json().catch(() => ({}))
    } catch (error: any) {
      last = error?.message ?? String(error)
      continue
    }
    if (status === 200 && answer.url?.startsWith('https://')) {
      for (const k of Object.keys(done)) if (Date.now() - done[k].at > REUSE_FOR) delete done[k]
      done[key] = { url: answer.url, at: Date.now() }
      await fs.writeFile(hostedFile(), JSON.stringify(done))
      return answer.url
    }
    last = answer.error ?? `HTTP ${status}`
    if (status === 507) throw new Error(`stop: ${last}. The daily allowance resets at 00:00 UTC (11 am Sydney time in summer, 10 am in winter)`)
    if (status === 401) throw new Error('stop: the sync key doesn’t match the server')
    if ([400, 404, 413, 501].includes(status)) throw new Error(`stop: ${last}`)
  }
  throw new Error(last || 'upload failed')
}

// MARK: Cropping scans

export interface CropBox { left: number; top: number; right: number; bottom: number } // fractions of the picture to cut off each side

/** Crops pictures in place. The first time a picture is cropped its original goes into an "Originals"
 *  folder beside it, and every later crop starts from that original, so crops can be redone or undone. */
async function cropImages(paths: string[], crop: CropBox): Promise<{ done: number; failed: string[] }> {
  let done = 0
  const failed: string[] = []
  for (const file of paths) {
    try {
      const originals = path.join(path.dirname(file), 'Originals')
      const original = path.join(originals, path.basename(file))
      if (!existsSync(original)) {
        await fs.mkdir(originals, { recursive: true })
        await fs.copyFile(file, original)
      }
      const image = nativeImage.createFromPath(original)
      if (image.isEmpty()) throw new Error('couldn’t open it')
      const { width, height } = image.getSize()
      const clamp = (v: number) => Math.max(0, Math.min(0.45, v || 0))
      const x = Math.round(width * clamp(crop.left))
      const y = Math.round(height * clamp(crop.top))
      const w = Math.max(10, width - x - Math.round(width * clamp(crop.right)))
      const h = Math.max(10, height - y - Math.round(height * clamp(crop.bottom)))
      const cropped = image.crop({ x, y, width: w, height: h })
      const ext = path.extname(file).toLowerCase()
      await fs.writeFile(file, ext === '.png' ? cropped.toPNG() : cropped.toJPEG(92))
      done++
    } catch (error: any) {
      failed.push(`${path.basename(file)}: ${error?.message ?? error}`)
    }
  }
  return { done, failed }
}

async function restoreOriginals(paths: string[]): Promise<number> {
  let n = 0
  for (const file of paths) {
    const original = path.join(path.dirname(file), 'Originals', path.basename(file))
    if (existsSync(original)) { await fs.copyFile(original, file); n++ }
  }
  return n
}

// MARK: Label printer serial port (the same way the Card Identifier talks to it with pyserial)

let printerPort: any = null

async function serialPorts(): Promise<{ path: string; description: string }[]> {
  const { SerialPort } = require('serialport') as typeof import('serialport')
  const list = await SerialPort.list()
  return list.map((p: any) => ({ path: p.path, description: [p.friendlyName, p.manufacturer].filter(Boolean).join(' · ') || p.path }))
}

async function serialOpen(path: string, send: (channel: string, payload: unknown) => void) {
  await serialClose()
  const { SerialPort } = require('serialport') as typeof import('serialport')
  await new Promise<void>((resolve, reject) => {
    const port = new SerialPort({ path, baudRate: 115200, autoOpen: false })
    port.open((error: Error | null) => {
      if (error) return reject(new Error(`Couldn’t open ${path}: ${error.message}`))
      printerPort = port
      // pyserial raises DTR and RTS when it opens a port; do the same.
      port.set({ dtr: true, rts: true }, () => undefined)
      port.on('data', (data: Buffer) => send('serialData', data.toString('latin1')))
      port.on('close', () => { if (printerPort === port) { printerPort = null; send('serialClosed', path) } })
      port.on('error', (e: Error) => send('serialData', `\nerr: ${e.message}\n`))
      resolve()
    })
  })
}

async function serialWrite(data: Uint8Array) {
  const port = printerPort
  if (!port) throw new Error('The printer isn’t connected.')
  await new Promise<void>((resolve, reject) => port.write(Buffer.from(data), (e: Error | null) => (e ? reject(e) : resolve())))
  await new Promise<void>((resolve, reject) => port.drain((e: Error | null) => (e ? reject(e) : resolve())))
}

async function serialClose() {
  const port = printerPort
  printerPort = null
  if (port?.isOpen) await new Promise<void>((resolve) => port.close(() => resolve()))
}

// MARK: Registration

let chosenPort = ''

export function setupDevices(win: BrowserWindow) {
  const ses = session.defaultSession
  ses.setPermissionCheckHandler((_wc, permission) => ['serial', 'media', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission))
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(['media', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission)))
  ses.setDevicePermissionHandler((details) => details.deviceType === 'serial')
  ses.on('select-serial-port', (event, portList, _wc, callback) => {
    event.preventDefault()
    const pick = portList.find((p) => p.portName === chosenPort || p.portId === chosenPort) ?? portList.find((p) => /bluetooth/i.test(p.displayName ?? '')) ?? portList[0]
    callback(pick ? pick.portId : '')
  })
  ses.on('serial-port-added', () => win.webContents.send('serialChanged'))
  ses.on('serial-port-removed', () => win.webContents.send('serialChanged'))
}

export function registerExtras(getWindow: () => BrowserWindow | null) {
  const send = (channel: string, payload: unknown) => getWindow()?.webContents.send(channel, payload)
  ipcMain.handle('loadCardIndex', (_e, force: boolean) => loadCardIndex(force, (text) => send('cardIndexStatus', text)))
  ipcMain.handle('fetchImage', (_e, url: string) => fetchImage(url))
  ipcMain.handle('readImageFile', (_e, file: string) => readImageFile(file))
  ipcMain.handle('savePhoto', (_e, dataURL: string, stem: string) => savePhoto(dataURL, stem))
  ipcMain.handle('saveImageTo', (_e, dataURL: string, dir: string, stem: string) => saveImageTo(dataURL, dir, stem))
  ipcMain.handle('copyScan', (_e, source: string, dir: string, stem: string) => copyScan(source, dir, stem))
  ipcMain.handle('chooseFolder', async (_e, current: string) => {
    const win = getWindow()
    if (!win) return null
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: current || app.getPath('pictures') })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('openPath', (_e, target: string) => shell.openPath(target))
  ipcMain.handle('picturesFolder', () => path.join(app.getPath('pictures'), 'Card scans'))
  ipcMain.handle('listScanners', () => listScanners())
  ipcMain.handle('scan', (_e, options) => scan(send, options))
  ipcMain.handle('stopScan', () => stopScan())
  ipcMain.handle('uploadPhoto', (_e, file: string, host: PhotoHost) => uploadPhoto(file, host))
  // Only card scans this app saved are passed here (when a page is cropped or read again).
  ipcMain.handle('deleteOwnFiles', async (_e, paths: string[]) => {
    for (const file of paths) if (/\.(jpe?g|png)$/i.test(file)) await fs.unlink(file).catch(() => undefined)
  })
  ipcMain.handle('cropImages', (_e, paths: string[], crop: CropBox) => cropImages(paths, crop))
  ipcMain.handle('restoreOriginals', (_e, paths: string[]) => restoreOriginals(paths))
  ipcMain.handle('originalImage', async (_e, file: string) => {
    const original = path.join(path.dirname(file), 'Originals', path.basename(file))
    return readImageFile(existsSync(original) ? original : file)
  })
  ipcMain.handle('chooseImages', async (_e, folder: string) => {
    const win = getWindow()
    if (!win) return []
    const result = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], defaultPath: folder || undefined, filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png'] }] })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('fileExists', (_e, file: string) => existsSync(file))
  ipcMain.handle('chooseSerialPort', (_e, portName: string) => { chosenPort = portName })
  ipcMain.handle('serialPorts', () => serialPorts())
  ipcMain.handle('serialOpen', (_e, path: string) => serialOpen(path, send))
  ipcMain.handle('serialWrite', (_e, data: Uint8Array) => serialWrite(data))
  ipcMain.handle('serialClose', () => serialClose())
  ipcMain.handle('readTextFile', async () => {
    const win = getWindow()
    if (!win) return null
    const result = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Card Identifier settings or designs', extensions: ['json'] }] })
    if (result.canceled || !result.filePaths[0]) return null
    return fs.readFile(result.filePaths[0], 'utf8')
  })
}
