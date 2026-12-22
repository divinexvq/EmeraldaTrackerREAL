import { bridge } from './bridge'
import { scans } from './photoid'
import { Observable } from './util'

// ScanJet (or any WIA scanner) through the Card Identifier's wia-bridge.ps1. Each page goes to Photo ID,
// where its cards are recognised and saved as separate pictures named after the card.

export type ScanSides = 'fronts' | 'alternate' | 'detect'

export interface ScannerSettings {
  device: string
  dpi: number
  sides: ScanSides
  dir: string
  borderMm: number
  duplex: boolean
}

const KEY = 'Emeralda.scanner'

class ScannerStore extends Observable {
  devices: { id: string; name: string }[] = []
  listing = false
  scanning = false
  message = ''
  nextSeq = 1
  pages = 0
  settings: ScannerSettings = { device: '', dpi: 300, sides: 'fronts', dir: '', borderMm: 3, duplex: false, ...this.read() }
  private listening = false

  private read(): Partial<ScannerSettings> {
    try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} }
  }

  set(change: Partial<ScannerSettings>) {
    this.settings = { ...this.settings, ...change }
    try { localStorage.setItem(KEY, JSON.stringify(this.settings)) } catch {}
    this.changed()
  }

  async refresh() {
    this.listing = true
    this.message = ''
    this.changed()
    try {
      this.devices = await bridge.listScanners()
      if (!this.devices.some((d) => d.id === this.settings.device)) this.set({ device: this.devices[0]?.id ?? '' })
      if (!this.devices.length) this.message = 'No scanner found. Check the ScanJet is on and installed in Windows (Settings → Bluetooth & devices → Printers & scanners).'
    } catch (error: any) {
      this.message = error?.message ?? String(error)
    } finally {
      this.listing = false
      this.changed()
    }
    if (!this.settings.dir) this.set({ dir: await bridge.picturesFolder() })
  }

  async scan() {
    if (this.scanning) return
    if (!this.listening) {
      this.listening = true
      bridge.onScanPage((page) => this.page(page))
    }
    this.scanning = true
    this.pages = 0
    this.message = 'Scanning…'
    this.changed()
    try {
      const result = await bridge.scan({ device: this.settings.device, dpi: this.settings.dpi, duplex: this.settings.duplex })
      this.message = result.error ?? `Scanned ${result.pages} ${result.pages === 1 ? 'page' : 'pages'}.`
    } catch (error: any) {
      this.message = error?.message ?? String(error)
    } finally {
      this.scanning = false
      this.changed()
    }
  }

  stop() {
    this.message = 'Stopping after this page…'
    this.changed()
    bridge.stopScan()
  }

  private sideForPage(n: number): 'front' | 'back' | 'detect' {
    if (this.settings.sides === 'alternate') return n % 2 === 1 ? 'front' : 'back'
    if (this.settings.sides === 'detect') return 'detect'
    return 'front'
  }

  private page(page: { path: string; dataURL: string }) {
    this.pages += 1
    const side = this.sideForPage(this.pages)
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    scans.addFiles([{ name: `Scan ${stamp}${side === 'back' ? ' (backs)' : ''}`, dataURL: page.dataURL, path: page.path,
      scan: { seq: this.nextSeq, dir: this.settings.dir, borderMm: this.settings.borderMm, dpi: this.settings.dpi, side, path: page.path } }])
    this.changed()
  }
}

export const scanner = new ScannerStore()
