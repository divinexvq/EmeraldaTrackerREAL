import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from 'electron'
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, promises as fs, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import QRCode from 'qrcode'
import { registerExtras, setupDevices } from './extras'

declare const __BUILD_NUMBER__: number
const BUILD = typeof __BUILD_NUMBER__ === 'number' ? __BUILD_NUMBER__ : 0
const REPO = 'divinexvq/EmeraldaTrackerREAL'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

let window: BrowserWindow | null = null

if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => {
  if (window) {
    if (window.isMinimized()) window.restore()
    window.focus()
  }
})

const dataDir = () => app.getPath('userData')
const cacheDir = () => path.join(app.getPath('userData'), 'cache')

function safeName(name: string): string {
  const normalized = path.normalize(name).replace(/^([/\\])+/, '')
  if (normalized.startsWith('..') || path.isAbsolute(normalized)) throw new Error('Bad file name')
  return normalized
}

async function readText(base: string, name: string): Promise<string | null> {
  try { return await fs.readFile(path.join(base, safeName(name)), 'utf8') } catch { return null }
}

async function writeText(base: string, name: string, text: string) {
  const target = path.join(base, safeName(name))
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temp = `${target}.${process.pid}.tmp`
  await fs.writeFile(temp, text, 'utf8')
  await fs.rename(temp, target)
}

// MARK: Secrets (Windows DPAPI through safeStorage)

const secretsFile = () => path.join(dataDir(), 'secrets.json')

async function readSecrets(): Promise<Record<string, string>> {
  try { return JSON.parse(await fs.readFile(secretsFile(), 'utf8')) } catch { return {} }
}

async function getSecret(name: string): Promise<string | null> {
  const stored = (await readSecrets())[name]
  if (!stored) return name === 'claude-api-key' ? process.env.ANTHROPIC_API_KEY ?? null : null
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(stored, 'base64')) : Buffer.from(stored, 'base64').toString('utf8')
  } catch {
    return null
  }
}

async function setSecret(name: string, value: string | null) {
  const secrets = await readSecrets()
  if (value) secrets[name] = (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(value) : Buffer.from(value, 'utf8')).toString('base64')
  else delete secrets[name]
  await writeText(dataDir(), 'secrets.json', JSON.stringify(secrets))
}

// MARK: Window

function createWindow() {
  window = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#0a1210',
    title: 'Emeralda Tracker',
    icon: path.join(__dirname, '..', 'dist', 'logo.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#070d0a', symbolColor: '#cfe7da', height: 34 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })
  setupDevices(window)
  window.once('ready-to-show', () => window?.show())
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file:')) {
      event.preventDefault()
      if (/^https?:/i.test(url)) shell.openExternal(url)
    }
  })
  window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  window.on('closed', () => { window = null })
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  registerIPC()
  registerExtras(() => window)
  createWindow()
  if (app.isPackaged) setTimeout(() => checkForUpdates(false), 4000)
  setInterval(() => app.isPackaged && checkForUpdates(false), 3 * 3600_000)
})

app.on('window-all-closed', () => {
  phoneServer?.close()
  app.quit()
})

// MARK: IPC

function registerIPC() {
  ipcMain.handle('http', async (_event, request: { url: string; method?: string; headers?: Record<string, string>; body?: string; timeout?: number }) => {
    if (!/^https:\/\//i.test(request.url)) throw new Error('Only https addresses are allowed.')
    const response = await fetch(request.url, {
      method: request.method ?? 'GET',
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(request.timeout ?? 40000)
    })
    return { status: response.status, body: await response.text() }
  })
  ipcMain.handle('readData', (_e, name: string) => readText(dataDir(), name))
  ipcMain.handle('writeData', (_e, name: string, text: string) => writeText(dataDir(), name, text))
  ipcMain.handle('readCache', (_e, name: string) => readText(cacheDir(), name))
  ipcMain.handle('writeCache', (_e, name: string, text: string) => writeText(cacheDir(), name, text))
  ipcMain.handle('getSecret', (_e, name: string) => getSecret(name))
  ipcMain.handle('setSecret', (_e, name: string, value: string | null) => setSecret(name, value))
  ipcMain.handle('dataFolder', () => dataDir())
  ipcMain.handle('showInFolder', (_e, target: string) => {
    if (existsSync(target)) shell.showItemInFolder(target)
    else shell.openPath(dataDir())
  })
  ipcMain.handle('openExternal', (_e, url: string) => {
    if (/^https?:/i.test(url)) return shell.openExternal(url)
  })
  ipcMain.handle('saveText', async (_e, defaultName: string, text: string) => {
    if (!window) return false
    const result = await dialog.showSaveDialog(window, { defaultPath: path.join(app.getPath('documents'), defaultName) })
    if (result.canceled || !result.filePath) return false
    await fs.writeFile(result.filePath, text, 'utf8')
    return true
  })
  ipcMain.handle('openText', async () => {
    if (!window) return null
    const result = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'Library', extensions: ['json'] }] })
    if (result.canceled || !result.filePaths[0]) return null
    return fs.readFile(result.filePaths[0], 'utf8')
  })
  ipcMain.handle('ebaySearch', (_e, keyword: string, page: number) => ebaySearch(keyword, page))
  ipcMain.handle('ebaySignIn', (_e, keyword: string) => ebaySignIn(keyword))
  ipcMain.handle('ebaySignOut', async () => {
    const { session } = await import('electron')
    await session.fromPartition('persist:ebay').clearStorageData()
  })
  ipcMain.handle('updateStatus', () => updateStatus)
  ipcMain.handle('checkForUpdates', () => checkForUpdates(true))
  ipcMain.handle('installUpdate', () => installUpdate())
  ipcMain.handle('phoneStart', () => startPhone())
  ipcMain.handle('phoneStop', () => { phoneServer?.close(); phoneServer = null })
  ipcMain.handle('appInfo', () => ({ version: app.getVersion(), build: BUILD, platform: process.platform }))
}

// MARK: eBay sold listings (a hidden browser window, like the Mac's WKWebView)

const READ_SCRIPT = `(() => {
  const cards = Array.from(document.querySelectorAll('li.s-card, li.s-item'));
  return JSON.stringify(cards.map(card => ({
    id: card.getAttribute('data-listingid') || ((card.querySelector('a[href*="/itm/"]') || {}).href || '').replace(/.*\\/itm\\/(\\d+).*/, '$1'),
    text: card.innerText || '',
    img: (card.querySelector('img') || {}).currentSrc || (card.querySelector('img') || {}).src || ''
  })).filter(card => card.id && /^\\d+$/.test(card.id) && !/shop on ebay/i.test(card.text)));
})()`

const signInWall = (url: string) => /signin\.ebay|splashui|\/challenge/i.test(url)

function soldURL(keyword: string, page: number) {
  const params = new URLSearchParams({ _nkw: keyword, LH_Sold: '1', LH_Complete: '1', _sop: '13', rt: 'nc', _ipg: '60', _pgn: String(Math.max(page, 1)) })
  return `https://www.ebay.com/sch/i.html?${params}`
}

let ebayWindow: BrowserWindow | null = null
let ebayBusy: Promise<unknown> = Promise.resolve()

function ebayView(show = false): BrowserWindow {
  if (!ebayWindow || ebayWindow.isDestroyed()) {
    ebayWindow = new BrowserWindow({
      width: 1100,
      height: 780,
      show,
      title: 'eBay',
      parent: window ?? undefined,
      autoHideMenuBar: true,
      webPreferences: { partition: 'persist:ebay', contextIsolation: true, sandbox: true }
    })
    ebayWindow.webContents.setUserAgent(UA)
    ebayWindow.on('close', (event) => {
      if (!quitting) {
        event.preventDefault()
        ebayWindow?.hide()
        ebaySignInDone?.()
      }
    })
  }
  return ebayWindow
}

let quitting = false
app.on('before-quit', () => { quitting = true })
let ebaySignInDone: (() => void) | null = null

async function readRows(view: BrowserWindow) {
  try { return JSON.parse(await view.webContents.executeJavaScript(READ_SCRIPT)) as { id: string; text: string; img: string }[] } catch { return [] }
}

function ebaySearch(keyword: string, page: number) {
  const run = async () => {
    const view = ebayView(false)
    try { await view.loadURL(soldURL(keyword, page)) } catch {}
    let rows: { id: string; text: string; img: string }[] = []
    for (let i = 0; i < 24; i++) {
      const url = view.webContents.getURL()
      if (signInWall(url)) {
        await new Promise((r) => setTimeout(r, 700))
        if (i > 6) return { rows: [], needsSignIn: true }
        continue
      }
      rows = await readRows(view)
      if (rows.length >= 10) break
      if (rows.length && i > 4) break
      await new Promise((r) => setTimeout(r, 500))
    }
    return { rows, needsSignIn: signInWall(view.webContents.getURL()) && !rows.length }
  }
  const task = ebayBusy.then(run, run)
  ebayBusy = task.catch(() => undefined)
  return task
}

function ebaySignIn(keyword: string): Promise<{ id: string; text: string; img: string }[]> {
  return new Promise((resolve) => {
    const view = ebayView(true)
    view.show()
    let done = false
    const finish = (rows: { id: string; text: string; img: string }[]) => {
      if (done) return
      done = true
      clearInterval(timer)
      ebaySignInDone = null
      resolve(rows)
    }
    ebaySignInDone = () => finish([])
    view.loadURL(soldURL(keyword, 1)).catch(() => undefined)
    const timer = setInterval(async () => {
      if (view.isDestroyed()) return finish([])
      const url = view.webContents.getURL()
      if (signInWall(url) || !url.includes('/sch/')) return
      const rows = await readRows(view)
      if (rows.length) {
        view.hide()
        finish(rows)
      }
    }, 900)
  })
}

// MARK: Phone photos (a page on this PC that a phone on the same Wi-Fi can open)

let phoneServer: http.Server | null = null
let phoneLink: { url: string; qr: string } | null = null

function lanAddress(): string | undefined {
  const candidates: string[] = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list ?? []) if (item.family === 'IPv4' && !item.internal) candidates.push(item.address)
  }
  return candidates.find((a) => a.startsWith('192.168.')) ?? candidates.find((a) => a.startsWith('10.')) ?? candidates.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) ?? candidates[0]
}

const PHONE_PAGE = (token: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Send to Emeralda Tracker</title><style>
body{margin:0;font-family:-apple-system,system-ui,sans-serif;background:#0a1210;color:#eef;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{padding:28px;max-width:420px;text-align:center}h1{font-size:22px;margin:0 0 6px;color:#6eeea3}p{color:#b9cfc4;font-size:15px}
label{display:block;margin:22px 0 10px;padding:18px;border-radius:16px;background:linear-gradient(135deg,#8cfabd,#29c287);color:#041;font-weight:700;font-size:18px}
input{display:none}#log{font-size:14px;color:#9fd}</style></head><body><main><h1>Emeralda Tracker</h1>
<p>Take a photo of your cards. It goes straight to Photo ID on your PC.</p>
<label>Take or choose photos<input id="f" type="file" accept="image/*" capture="environment" multiple></label><div id="log"></div></main>
<script>const log=document.getElementById('log');document.getElementById('f').onchange=async e=>{for(const file of e.target.files){log.textContent='Sending '+file.name+'…';
try{const r=await fetch('/p/${token}',{method:'POST',headers:{'Content-Type':file.type||'image/jpeg','X-Name':encodeURIComponent(file.name)},body:file});log.textContent=r.ok?'Sent. Take another?':'That didn’t send. Try again.'}catch(_){log.textContent='That didn’t send. Is the PC still on?'}}e.target.value=''}</script></body></html>`

async function startPhone() {
  const address = lanAddress()
  if (!address) throw new Error('This PC doesn’t seem to be on Wi-Fi or a network. Join the same network as your phone, then try again.')
  if (phoneServer && phoneLink?.url.includes(address)) return phoneLink
  phoneServer?.close()
  const token = Math.random().toString(36).slice(2, 10)
  phoneServer = http.createServer((request, response) => {
    if (request.url !== `/p/${token}`) { response.writeHead(404).end(); return }
    if (request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(PHONE_PAGE(token))
      return
    }
    if (request.method !== 'POST') { response.writeHead(405).end(); return }
    const type = String(request.headers['content-type'] ?? 'image/jpeg')
    if (!type.startsWith('image/')) { response.writeHead(415).end(); return }
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 40 * 1024 * 1024) { response.writeHead(413).end(); request.destroy(); return }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (response.writableEnded) return
      const name = decodeURIComponent(String(request.headers['x-name'] ?? 'Phone photo.jpg'))
      window?.webContents.send('phonePhoto', { name, dataURL: `data:${type};base64,${Buffer.concat(chunks).toString('base64')}` })
      response.writeHead(204).end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    phoneServer!.once('error', reject)
    phoneServer!.listen(0, '0.0.0.0', () => resolve())
  })
  const port = (phoneServer.address() as { port: number }).port
  const url = `http://${address}:${port}/p/${token}`
  phoneLink = { url, qr: await QRCode.toDataURL(url, { margin: 1, width: 360, color: { dark: '#04130c', light: '#ffffff' } }) }
  return phoneLink
}

// MARK: Updates (GitHub releases named windows-N, published by .github/workflows/build-windows.yml)

type UpdateState = 'idle' | 'checking' | 'downloading' | 'ready' | 'installing' | 'upToDate' | 'failed' | 'disabled'
let updateStatus: { state: UpdateState; build?: number; current: number; message?: string; notes?: string } = { state: app.isPackaged ? 'idle' : 'disabled', current: BUILD }
let stagedInstaller: string | null = null

function publish(change: Partial<typeof updateStatus>) {
  updateStatus = { ...updateStatus, ...change, current: BUILD }
  window?.webContents.send('updateStatus', updateStatus)
  return updateStatus
}

async function checkForUpdates(userInitiated: boolean) {
  if (!app.isPackaged) return publish({ state: 'disabled', message: 'Updates work in the installed app.' })
  if (['checking', 'downloading', 'installing'].includes(updateStatus.state)) return updateStatus
  if (updateStatus.state === 'ready' && !userInitiated) return updateStatus
  publish({ state: 'checking', message: undefined })
  try {
    const response = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'EmeraldaTracker' },
      signal: AbortSignal.timeout(30000)
    })
    if (!response.ok) throw new Error(`GitHub answered ${response.status}.`)
    const releases = (await response.json()) as { tag_name: string; body?: string; draft?: boolean; assets: { name: string; browser_download_url: string }[] }[]
    let best: { build: number; url: string; notes: string } | null = null
    for (const release of releases) {
      const match = /^windows-(\d+)$/.exec(release.tag_name)
      const asset = release.assets.find((a) => a.name.toLowerCase().endsWith('.exe'))
      if (!match || !asset || release.draft) continue
      const build = parseInt(match[1], 10)
      if (!best || build > best.build) best = { build, url: asset.browser_download_url, notes: release.body ?? '' }
    }
    if (!best || best.build <= BUILD) return publish({ state: 'upToDate' })
    publish({ state: 'downloading', build: best.build })
    const target = path.join(app.getPath('temp'), `EmeraldaTracker-Setup-${best.build}.exe`)
    const download = await fetch(best.url, { headers: { 'User-Agent': 'EmeraldaTracker' }, redirect: 'follow' })
    if (!download.ok || !download.body) throw new Error(`The download answered ${download.status}.`)
    await pipeline(Readable.fromWeb(download.body as any), createWriteStream(target))
    stagedInstaller = target
    return publish({ state: 'ready', build: best.build, notes: best.notes })
  } catch (error: any) {
    return publish({ state: 'failed', message: error?.message ?? String(error) })
  }
}

function installUpdate() {
  if (!stagedInstaller || !existsSync(stagedInstaller)) return publish({ state: 'failed', message: 'The downloaded update is gone. Check for updates again.' })
  publish({ state: 'installing' })
  // A small batch file does the swap: it waits until every Emeralda Tracker window has closed (the installer
  // refuses to replace a running app), installs silently, then opens the new version. Writing it to a file
  // avoids cmd.exe mangling quoted paths, which made earlier updates fail with an error beep.
  const exe = path.basename(process.execPath)
  const log = path.join(app.getPath('userData'), 'update.log')
  const script = path.join(app.getPath('temp'), 'EmeraldaTracker-update.cmd')
  // Every Windows tool is called by its full path: a different "find" earlier on the PATH (from Git or
  // other tools) made the old script sit waiting forever.
  const sys = '%SystemRoot%\\System32'
  const lines = [
    '@echo off',
    `echo %date% %time% installing ${path.basename(stagedInstaller)} > "${log}"`,
    'set /a tries=0',
    ':wait',
    `"${sys}\\tasklist.exe" /FI "IMAGENAME eq ${exe}" /NH 2>nul | "${sys}\\findstr.exe" /I /C:"${exe}" >nul`,
    'if errorlevel 1 goto install',
    'set /a tries+=1',
    `if %tries% geq 20 "${sys}\\taskkill.exe" /F /IM "${exe}" >> "${log}" 2>&1`,
    'if %tries% geq 25 goto install',
    `"${sys}\\ping.exe" -n 2 127.0.0.1 >nul`,
    'goto wait',
    ':install',
    `"${sys}\\ping.exe" -n 2 127.0.0.1 >nul`,
    `"${stagedInstaller}" /S >> "${log}" 2>&1`,
    `echo installer exit code %errorlevel% >> "${log}"`,
    `if exist "${process.execPath}" start "" "${process.execPath}"`,
    `del "%~f0"`
  ]
  // A tiny VBScript starts the batch file with no window at all.
  const vbs = path.join(app.getPath('temp'), 'EmeraldaTracker-update.vbs')
  try {
    writeFileSync(script, lines.join('\r\n') + '\r\n', 'utf8')
    writeFileSync(vbs, `CreateObject("WScript.Shell").Run "cmd.exe /d /c """"${script}""""", 0, False\r\n`, 'utf8')
  } catch (error: any) {
    return publish({ state: 'failed', message: `Couldn’t prepare the update: ${error?.message ?? error}` })
  }
  const wscript = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wscript.exe')
  const child = spawn(wscript, ['//B', '//Nologo', vbs], { detached: true, stdio: 'ignore', windowsHide: true, cwd: app.getPath('temp') })
  child.unref()
  setTimeout(() => {
    quitting = true
    phoneServer?.close()
    for (const w of BrowserWindow.getAllWindows()) w.destroy()
    app.quit()
    setTimeout(() => app.exit(0), 2000)
  }, 300)
  return updateStatus
}
