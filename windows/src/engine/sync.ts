import { bridge } from './bridge'
import { emptyChange, Library, SyncChange, SyncKind } from './library'
import { Observable } from './util'

// SyncEngine.swift: per-record sync with the Cloudflare server in sync-server/. Records are sent with
// the same kinds, ids and JSON as the Mac and iPhone, so all three devices share one library.

const KINDS: SyncKind[] = ['collection', 'lot', 'sale', 'snapshot', 'show', 'event']
const PUSH_LIMIT = 15
const INTERVAL = 30_000
const STATE_FILE = 'sync-state.json'
const ADDRESS_KEY = 'EmeraldaSync.address'
const SECRET = 'sync-key'

interface SyncState {
  deviceID: string
  lastSeq: number
  started: boolean
  synced: Record<string, string>
}

const newState = (deviceID = `Windows-${crypto.randomUUID().slice(0, 6).toUpperCase()}`): SyncState => ({ deviceID, lastSeq: 0, started: false, synced: {} })

/** Sorted-key JSON, the same canonical form the Swift apps hash. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).filter((k) => (value as any)[k] !== undefined && (value as any)[k] !== null).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as any)[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const key = (kind: string, id: string) => `${kind}/${id}`

export class SyncEngine extends Observable {
  phase: 'off' | 'idle' | 'syncing' = 'off'
  lastSynced?: Date
  lastError?: string
  pendingMassDelete?: number
  address = localStorage.getItem(ADDRESS_KEY) ?? ''
  hasKey = false

  private library?: Library
  private state: SyncState = newState()
  private token?: string
  private loop?: ReturnType<typeof setInterval>
  private soon?: ReturnType<typeof setTimeout>
  private running = false
  private runAgain = false
  private allowMassDelete = false

  get isConfigured() {
    return !!this.address && this.hasKey
  }

  /** The same Cloudflare server hosts eBay listing photos. */
  get photoHost(): { address: string; key: string } | undefined {
    return this.address && this.token ? { address: this.address, key: this.token } : undefined
  }

  async attach(library: Library) {
    this.library = library
    try {
      const text = await bridge.readData(STATE_FILE)
      if (text) this.state = { ...newState(), ...JSON.parse(text) }
    } catch {}
    this.token = (await bridge.getSecret(SECRET)) ?? undefined
    this.hasKey = !!this.token
    library.onSaved = () => this.syncSoon()
    this.restart()
    this.changed()
  }

  private saveState() {
    bridge.writeData(STATE_FILE, JSON.stringify(this.state)).catch(() => undefined)
  }

  async configure(rawAddress: string, rawKey?: string) {
    let address = rawAddress.trim()
    if (address && !/^https?:/i.test(address)) address = 'https://' + address
    address = address.replace(/\/+$/, '')
    const changedServer = address !== this.address
    this.address = address
    localStorage.setItem(ADDRESS_KEY, address)
    if (rawKey !== undefined) {
      const trimmed = rawKey.trim()
      await bridge.setSecret(SECRET, trimmed || null)
      this.token = trimmed || undefined
      this.hasKey = !!trimmed
    }
    if (changedServer) {
      this.state = newState(this.state.deviceID)
      this.saveState()
      this.lastSynced = undefined
    }
    this.lastError = undefined
    this.pendingMassDelete = undefined
    this.restart()
    this.changed()
  }

  async turnOff() {
    await this.configure('', '')
    this.phase = 'off'
    this.changed()
  }

  static makeKey(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(24))
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  }

  get setupCode(): string | undefined {
    if (!this.address || !this.token) return undefined
    return 'emeralda-sync:' + btoa(JSON.stringify({ address: this.address, key: this.token }))
  }

  async applySetupCode(text: string): Promise<boolean> {
    const trimmed = text.trim()
    if (!trimmed.startsWith('emeralda-sync:')) return false
    try {
      const payload = JSON.parse(atob(trimmed.slice('emeralda-sync:'.length)))
      if (!payload.address || !payload.key) return false
      await this.configure(payload.address, payload.key)
      return true
    } catch {
      return false
    }
  }

  syncSoon() {
    if (!this.isConfigured) return
    clearTimeout(this.soon)
    this.soon = setTimeout(() => this.syncNow(), 2000)
  }

  private restart() {
    clearInterval(this.loop)
    clearTimeout(this.soon)
    if (!this.isConfigured || !this.library) {
      this.phase = 'off'
      return
    }
    this.phase = 'idle'
    this.syncNow()
    this.loop = setInterval(() => this.syncNow(), INTERVAL)
  }

  async syncNow() {
    const library = this.library
    if (!library || !this.isConfigured) return
    if (this.running) { this.runAgain = true; return }
    this.running = true
    this.phase = 'syncing'
    this.changed()
    do {
      this.runAgain = false
      try {
        if (!this.state.started) {
          await this.pull(library, true)
          this.state.started = true
          this.saveState()
        }
        await this.push(library)
        await this.pull(library, false)
        this.lastSynced = new Date()
        this.lastError = undefined
      } catch (error: any) {
        this.lastError = error?.message ?? String(error)
      }
    } while (this.runAgain)
    this.running = false
    this.phase = this.isConfigured ? 'idle' : 'off'
    this.changed()
  }

  confirmMassDelete() {
    this.allowMassDelete = true
    this.pendingMassDelete = undefined
    this.syncNow()
  }

  restoreFromCloud() {
    this.state = { ...this.state, synced: {}, lastSeq: 0, started: false }
    this.saveState()
    this.pendingMassDelete = undefined
    this.syncNow()
  }

  // MARK: Push

  private async localRecords(library: Library) {
    const result = new Map<string, { kind: SyncKind; id: string; data: unknown; hash: string }>()
    const add = async (kind: SyncKind, items: { id: string }[]) => {
      for (const item of items) {
        result.set(key(kind, item.id), { kind, id: item.id, data: item, hash: await hash(canonical(item)) })
      }
    }
    await add('collection', library.collections)
    await add('lot', library.lots)
    await add('sale', library.sales)
    await add('snapshot', library.snapshots)
    await add('show', library.shows)
    await add('event', library.events)
    return result
  }

  private async push(library: Library) {
    if (library.loadError) throw new Error("Sync is paused because this device's library didn't load. Fix the library first, or use Restore from cloud.")
    const current = await this.localRecords(library)
    const upserts = [...current.entries()]
      .filter(([k, r]) => this.state.synced[k] !== r.hash)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([, r]) => r)
      .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
    const deletions = Object.keys(this.state.synced).filter((k) => !current.has(k)).sort()
    const syncedCount = Object.keys(this.state.synced).length
    if (deletions.length > 25 && deletions.length * 2 > syncedCount && !this.allowMassDelete) {
      this.pendingMassDelete = deletions.length
      throw new Error(`Sync is paused: this device would delete ${deletions.length} records everywhere.`)
    }
    this.allowMassDelete = false
    this.pendingMassDelete = undefined
    const now = Date.now()
    let batch: any[] = []
    let keys: [string, string | undefined][] = []
    const flush = async () => {
      if (!batch.length) return
      await this.request('POST', '/v1/push', { device: this.state.deviceID, records: batch })
      for (const [k, h] of keys) {
        if (h) this.state.synced[k] = h
        else delete this.state.synced[k]
      }
      this.saveState()
      batch = []
      keys = []
    }
    for (const record of upserts) {
      batch.push({ kind: record.kind, id: record.id, data: record.data, updatedAt: now })
      keys.push([key(record.kind, record.id), record.hash])
      if (batch.length === PUSH_LIMIT) await flush()
    }
    for (const k of deletions) {
      const slash = k.indexOf('/')
      if (slash < 0) { delete this.state.synced[k]; continue }
      batch.push({ kind: k.slice(0, slash), id: k.slice(slash + 1), deleted: true, updatedAt: now })
      keys.push([k, undefined])
      if (batch.length === PUSH_LIMIT) await flush()
    }
    await flush()
  }

  // MARK: Pull

  private async pull(library: Library, firstSync: boolean) {
    let more = true
    while (more) {
      const response = await this.request('GET', `/v1/changes?since=${this.state.lastSeq}`)
      const records: any[] = Array.isArray(response.records) ? response.records : []
      const change: SyncChange = emptyChange()
      for (const record of records) {
        const kind = record.kind as SyncKind
        if (!KINDS.includes(kind) || typeof record.id !== 'string') continue
        const k = key(kind, record.id)
        if (record.deleted) {
          ;(change.deleted[kind] ??= new Set()).add(record.id)
          delete this.state.synced[k]
          continue
        }
        if (!record.data || typeof record.data !== 'object') continue
        const data = { ...record.data, id: record.data.id ?? record.id }
        this.state.synced[k] = await hash(canonical(data))
        const target = { collection: change.collections, lot: change.lots, sale: change.sales, snapshot: change.snapshots, show: change.shows, event: change.events }[kind] as unknown[]
        target.push(data)
      }
      library.applySync(change, firstSync)
      if (typeof response.latest === 'number') this.state.lastSeq = Math.max(this.state.lastSeq, response.latest)
      this.saveState()
      more = response.more === true && records.length > 0
    }
  }

  // MARK: Network

  async testConnection(): Promise<string | undefined> {
    try {
      const response = await this.request('GET', '/v1/health')
      return response.ok === true ? undefined : 'The server answered, but not as expected.'
    } catch (error: any) {
      return error?.message ?? String(error)
    }
  }

  private async request(method: string, path: string, body?: unknown): Promise<any> {
    if (!this.token || !this.address) throw new Error("Sync isn't set up yet.")
    let response
    try {
      response = await bridge.http({
        url: this.address + path,
        method,
        headers: { Authorization: `Bearer ${this.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        timeout: 25000
      })
    } catch (error: any) {
      throw new Error(`Couldn't reach the sync server. ${error?.message ?? ''}`.trim())
    }
    let object: any = {}
    try { object = JSON.parse(response.body) } catch {}
    if (response.status >= 200 && response.status < 300) return object
    if (response.status === 401) throw new Error("The sync key doesn't match the server's SYNC_TOKEN.")
    if (response.status === 404 && !object.error) throw new Error('No sync server at that address.')
    throw new Error(`The sync server said: ${object.error ?? `HTTP ${response.status}`}`)
  }
}

export const sync = new SyncEngine()
