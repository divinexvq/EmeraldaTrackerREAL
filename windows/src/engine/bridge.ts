// What the Electron main process gives the app (see electron/preload.ts).
// Network calls go through main so TCGplayer, Claude and the sync server can be reached
// without browser CORS limits, and secrets are kept with Windows' own encryption (DPAPI).

export interface HttpRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  timeout?: number
}

export interface HttpResponse {
  status: number
  body: string
}

export interface EbayRow {
  id: string
  text: string
  img: string
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'downloading' | 'ready' | 'installing' | 'upToDate' | 'failed' | 'disabled'
  build?: number
  current: number
  message?: string
  notes?: string
}

export interface PhoneLink {
  url: string
  qr: string
}

export interface PhonePhoto {
  name: string
  dataURL: string
}

export interface Bridge {
  http(request: HttpRequest): Promise<HttpResponse>
  readData(name: string): Promise<string | null>
  writeData(name: string, text: string): Promise<void>
  readCache(name: string): Promise<string | null>
  writeCache(name: string, text: string): Promise<void>
  getSecret(name: string): Promise<string | null>
  setSecret(name: string, value: string | null): Promise<void>
  dataFolder(): Promise<string>
  showInFolder(path: string): Promise<void>
  openExternal(url: string): Promise<void>
  saveText(defaultName: string, text: string): Promise<boolean>
  openText(): Promise<string | null>
  ebaySearch(keyword: string, page: number): Promise<{ rows: EbayRow[]; needsSignIn: boolean }>
  ebaySignIn(keyword: string): Promise<EbayRow[]>
  ebaySignOut(): Promise<void>
  updateStatus(): Promise<UpdateStatus>
  checkForUpdates(): Promise<UpdateStatus>
  installUpdate(): Promise<UpdateStatus>
  onUpdateStatus(callback: (status: UpdateStatus) => void): void
  phoneStart(): Promise<PhoneLink>
  phoneStop(): Promise<void>
  onPhonePhoto(callback: (photo: PhonePhoto) => void): void
  appInfo(): Promise<{ version: string; build: number; platform: string }>
  onShortcut(callback: (name: string) => void): void
  loadCardIndex(force: boolean): Promise<{ index: Uint8Array; catalog: string; info: { built?: string; count?: number } }>
  onCardIndexStatus(callback: (text: string) => void): void
  fetchImage(url: string): Promise<string>
  readImageFile(path: string): Promise<string>
  savePhoto(dataURL: string, stem: string): Promise<string>
  copyScan(source: string, dir: string, stem: string): Promise<string>
  saveImageTo(dataURL: string, dir: string, stem: string): Promise<string>
  chooseFolder(current: string): Promise<string | null>
  openPath(path: string): Promise<string>
  picturesFolder(): Promise<string>
  listScanners(): Promise<{ id: string; name: string }[]>
  scan(options: { device: string; dpi: number; duplex: boolean }): Promise<{ pages: number; error?: string }>
  stopScan(): Promise<void>
  onScanPage(callback: (page: { path: string; dataURL: string }) => void): void
  uploadPhoto(path: string, host: { address: string; key: string }): Promise<string>
  fileExists(path: string): Promise<boolean>
  cropImages(paths: string[], crop: { left: number; top: number; right: number; bottom: number }): Promise<{ done: number; failed: string[] }>
  restoreOriginals(paths: string[]): Promise<number>
  deleteOwnFiles(paths: string[]): Promise<void>
  originalImage(path: string): Promise<string>
  chooseImages(folder: string): Promise<string[]>
  chooseSerialPort(portName: string): Promise<void>
  serialPorts(): Promise<{ path: string; description: string }[]>
  serialOpen(path: string): Promise<void>
  serialWrite(data: Uint8Array): Promise<void>
  serialClose(): Promise<void>
  onSerialData(callback: (text: string) => void): void
  onSerialClosed(callback: () => void): void
  readTextFile(): Promise<string | null>
  pathForFile(file: File): string
  onSerialChanged(callback: () => void): void
}

declare global {
  interface Window {
    api?: Bridge
  }
}

/** In a plain browser (tests, previews) there is no main process: fall back to fetch and memory. */
function browserBridge(): Bridge {
  const memory = new Map<string, string>()
  return {
    async http(request) {
      const response = await fetch(request.url, { method: request.method ?? 'GET', headers: request.headers, body: request.body })
      return { status: response.status, body: await response.text() }
    },
    async readData(name) { return memory.get('data:' + name) ?? localStorage.getItem('data:' + name) },
    async writeData(name, text) { memory.set('data:' + name, text); try { localStorage.setItem('data:' + name, text) } catch {} },
    async readCache(name) { return memory.get('cache:' + name) ?? null },
    async writeCache(name, text) { memory.set('cache:' + name, text) },
    async getSecret(name) { return memory.get('secret:' + name) ?? null },
    async setSecret(name, value) { if (value) memory.set('secret:' + name, value); else memory.delete('secret:' + name) },
    async dataFolder() { return '(browser preview)' },
    async showInFolder() {},
    async openExternal(url) { window.open(url, '_blank') },
    async saveText(name, text) {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
      link.download = name
      link.click()
      return true
    },
    async openText() { return null },
    async ebaySearch() { return { rows: [], needsSignIn: false } },
    async ebaySignIn() { return [] },
    async ebaySignOut() {},
    async updateStatus() { return { state: 'disabled', current: 0 } },
    async checkForUpdates() { return { state: 'disabled', current: 0 } },
    async installUpdate() { return { state: 'disabled', current: 0 } },
    onUpdateStatus() {},
    async phoneStart() { throw new Error('Phone photos need the Windows app.') },
    async phoneStop() {},
    onPhonePhoto() {},
    async appInfo() { return { version: 'preview', build: 0, platform: 'browser' } },
    onShortcut() {},
    async loadCardIndex() { throw new Error('The card index needs the Windows app.') },
    onCardIndexStatus() {},
    async fetchImage(url) {
      const blob = await (await fetch(url)).blob()
      return new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsDataURL(blob) })
    },
    async readImageFile() { throw new Error('Needs the Windows app.') },
    async savePhoto() { return '' },
    async copyScan() { return '' },
    async saveImageTo() { return '' },
    async chooseFolder() { return null },
    async openPath() { return '' },
    async picturesFolder() { return 'Card scans' },
    async listScanners() { return [] },
    async scan() { return { pages: 0, error: 'Scanning needs the Windows app.' } },
    async stopScan() {},
    onScanPage() {},
    async uploadPhoto() { throw new Error('Needs the Windows app.') },
    async fileExists() { return false },
    async cropImages() { return { done: 0, failed: [] } },
    async restoreOriginals() { return 0 },
    async deleteOwnFiles() {},
    async originalImage() { return '' },
    async chooseImages() { return [] },
    async chooseSerialPort() {},
    async serialPorts() { return [] },
    async serialOpen() { throw new Error('The printer needs the Windows app.') },
    async serialWrite() {},
    async serialClose() {},
    onSerialData() {},
    onSerialClosed() {},
    async readTextFile() { return null },
    pathForFile() { return '' },
    onSerialChanged() {}
  }
}

export const bridge: Bridge = (typeof window !== 'undefined' && window.api) || browserBridge()

export async function getJSON<T>(request: HttpRequest): Promise<{ status: number; data: T | null; text: string }> {
  const response = await bridge.http(request)
  let data: T | null = null
  try { data = JSON.parse(response.body) as T } catch { data = null }
  return { status: response.status, data, text: response.body }
}

export const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
