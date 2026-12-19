import { bridge } from './bridge'
import { coreName } from './catalog'
import { bestPrice, CardCondition, priceMap, RemoteCard, SlabGrade, VariantName, SLAB_GRADES } from './models'
import { settings } from './settings'
import { sound } from './sound'
import { search, standardOptions } from './tcgplayer'
import { foldTokens, newID, Observable } from './util'
import SKILL from './skill.json'

// ClaudeCardID.swift and the Photo ID store: each photo goes to Claude with the card identifier
// skill, Claude answers through the report_cards tool, and each card is matched on TCGplayer.

export const MODELS = [
  { id: 'claude-sonnet-5-5', title: 'Sonnet 5.5 — best balance' },
  { id: 'claude-opus-5-5', title: 'Opus 5.5 — most careful' },
  { id: 'claude-haiku-5-5', title: 'Haiku 5.5 — fastest, cheapest' }
]

const SECRET = 'claude-api-key'

export interface CardRead {
  position?: string
  name: string
  name_printed?: string
  language?: string
  set_name?: string
  set_code?: string
  number?: string
  rarity?: string
  variant?: string
  hp?: number
  is_sealed_product?: boolean
  graded?: { company?: string; grade?: string; cert_number?: string }
  condition?: { grade?: string; notes?: string }
  confidence?: string
  search_query?: string
  bounding_box?: { x: number; y: number; width: number; height: number }
  notes?: string
}

export const readIsJapanese = (read: CardRead) => (read.language ?? '').toLowerCase().includes('japan')

export function readCondition(read: CardRead): CardCondition {
  switch ((read.condition?.grade ?? '').toUpperCase()) {
    case 'LP': return 'Lightly Played'
    case 'MP': return 'Moderately Played'
    case 'HP': return 'Heavily Played'
    case 'DMG': return 'Damaged'
    default: return 'Near Mint'
  }
}

export function readSlab(read: CardRead): SlabGrade {
  const graded = read.graded
  if (!graded || !(graded.company ?? '').toUpperCase().includes('PSA') || !graded.grade) return 'Raw'
  const digits = graded.grade.replace(/[^0-9.]/g, '')
  const name = `PSA ${digits}`
  return (SLAB_GRADES as readonly string[]).includes(name) ? (name as SlabGrade) : 'Raw'
}

export function readVariantKey(read: CardRead): string | undefined {
  const text = (read.variant ?? '').toLowerCase()
  if (text.includes('1st') && text.includes('holo')) return '1stEditionHolofoil'
  if (text.includes('1st')) return '1stEditionNormal'
  if (text.includes('reverse')) return 'reverseHolofoil'
  if (text.includes('holo')) return 'holofoil'
  if (text.includes('normal') || text.includes('non')) return 'normal'
  return undefined
}

class ClaudeCardID extends Observable {
  hasKey = false
  private key?: string

  async load() {
    this.key = (await bridge.getSecret(SECRET)) ?? undefined
    this.hasKey = !!this.key
    this.changed()
  }

  async saveKey(value: string) {
    const trimmed = value.trim()
    await bridge.setSecret(SECRET, trimmed || null)
    this.key = trimmed || undefined
    this.hasKey = !!this.key
    this.changed()
  }

  private explain(status: number, message: string) {
    return status === 401 ? 'Claude rejected the API key. Check it in Settings → Photo ID.' : `Claude returned ${status}: ${message}`
  }

  async testKey(): Promise<string | undefined> {
    if (!this.key) return 'Add your Claude API key in Settings → Photo ID.'
    try {
      const response = await bridge.http({
        url: 'https://api.anthropic.com/v1/messages',
        method: 'POST',
        headers: { 'x-api-key': this.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: settings.photoModel, max_tokens: 8, messages: [{ role: 'user', content: 'Reply with OK.' }] }),
        timeout: 60000
      })
      if (response.status >= 200 && response.status < 300) return undefined
      let message = `HTTP ${response.status}`
      try { message = JSON.parse(response.body).error.message } catch {}
      return this.explain(response.status, message)
    } catch (error: any) {
      return error?.message ?? String(error)
    }
  }

  async identify(jpegBase64: string): Promise<{ cards: CardRead[]; photoNotes?: string; tokens: number }> {
    if (!this.key) throw new Error('Add your Claude API key in Settings → Photo ID.')
    const body = {
      model: settings.photoModel,
      max_tokens: 8000,
      system: [{ type: 'text', text: SKILL.instructions, cache_control: { type: 'ephemeral' } }],
      tools: [SKILL.tool],
      tool_choice: { type: 'auto' },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpegBase64 } },
          { type: 'text', text: 'Identify every Pokémon card or sealed product in this photo and report them with the tool.' }
        ]
      }]
    }
    for (let attempt = 0; ; attempt++) {
      const response = await bridge.http({
        url: 'https://api.anthropic.com/v1/messages',
        method: 'POST',
        headers: { 'x-api-key': this.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify(body),
        timeout: 180000
      })
      if ((response.status === 429 || response.status === 529 || response.status >= 500) && attempt < 2) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 2000))
        continue
      }
      if (response.status < 200 || response.status >= 300) {
        let message = response.body.slice(0, 200)
        try { message = JSON.parse(response.body).error.message } catch {}
        throw new Error(this.explain(response.status, message))
      }
      const envelope = JSON.parse(response.body)
      const blocks: any[] = envelope.content ?? []
      let input = blocks.find((b) => b.type === 'tool_use' && b.name === SKILL.tool.name)?.input
      if (!input) {
        const text = blocks.map((b) => b.text).filter(Boolean).join('\n')
        const start = text.indexOf('{')
        const end = text.lastIndexOf('}')
        if (start >= 0 && end > start) { try { input = JSON.parse(text.slice(start, end + 1)) } catch {} }
      }
      if (!input) throw new Error('Claude didn’t return card data for this photo.')
      const cards = (Array.isArray(input.cards) ? input.cards : []).filter((c: any) => c && typeof c.name === 'string' && c.name.trim())
      return { cards, photoNotes: input.photo_notes, tokens: (envelope.usage?.input_tokens ?? 0) + (envelope.usage?.output_tokens ?? 0) }
    }
  }
}

export const claude = new ClaudeCardID()

// MARK: Images

export function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('This photo couldn’t be opened.'))
    image.src = source
  })
}

export function scaled(image: HTMLImageElement, maxPixel: number, quality = 0.86): string {
  const scale = Math.min(1, maxPixel / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', quality)
}

export function crop(image: HTMLImageElement, box?: CardRead['bounding_box']): string | undefined {
  if (!box || box.width <= 0.02 || box.height <= 0.02) return undefined
  const m = 0.03
  const w = image.naturalWidth
  const h = image.naturalHeight
  const x = Math.max(0, box.x - m) * w
  const y = Math.max(0, box.y - m) * h
  const cw = Math.min(1 - Math.max(0, box.x - m), box.width + m * 2) * w
  const ch = Math.min(1 - Math.max(0, box.y - m), box.height + m * 2) * h
  if (cw <= 8 || ch <= 8) return undefined
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(cw)
  canvas.height = Math.round(ch)
  canvas.getContext('2d')!.drawImage(image, x, y, cw, ch, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.88)
}

// MARK: Scan store

export type ScanStatus = { kind: 'queued' | 'reading' | 'matching' | 'done' } | { kind: 'failed'; message: string }
export const statusLabel = (s: ScanStatus): string => {
  if (s.kind === 'failed') return s.message
  return { queued: 'Waiting', reading: 'Claude is reading…', matching: 'Finding on TCGplayer…', done: 'Done' }[s.kind]
}
export const statusBusy = (s: ScanStatus) => s.kind === 'queued' || s.kind === 'reading' || s.kind === 'matching'

export interface ScanPhoto {
  id: string
  name: string
  source: string
  preview: string
  width: number
  height: number
  status: ScanStatus
  cardIDs: string[]
  notes?: string
  tokens: number
}

export interface ScanCard {
  id: string
  photoID: string
  read: CardRead
  crop?: string
  candidates: RemoteCard[]
  chosenID?: string
  matching: boolean
  actions: Set<string>
}

export const chosenCard = (card: ScanCard) => card.candidates.find((c) => c.id === card.chosenID)

export function scanPrice(card: ScanCard): number | undefined {
  const chosen = chosenCard(card)
  if (!chosen) return undefined
  const prices = priceMap(chosen)
  const wanted = readVariantKey(card.read)
  const variant = wanted && prices[wanted] ? wanted : VariantName.preferred(prices, chosen.rarity)
  return variant ? bestPrice(prices[variant]) : undefined
}

export type ScanSelection = { photo: string } | { card: string } | undefined

function numberParts(text: string): [string, string] {
  const pieces = text.toLowerCase().replace(/ /g, '').split('/')
  const strip = (part: string) => {
    let out = ''
    let digits = ''
    for (const ch of part) {
      if (/\d/.test(ch)) digits += ch
      else {
        if (digits) { out += String(parseInt(digits, 10)); digits = '' }
        if (/\p{L}/u.test(ch)) out += ch
      }
    }
    if (digits) out += String(parseInt(digits, 10))
    return out
  }
  return [strip(pieces[0] ?? ''), pieces.length > 1 ? strip(pieces.slice(1).join('/')) : '']
}

export function scoreMatch(card: RemoteCard, read: CardRead): number {
  let score = 0
  if (read.number) {
    const [ah, at] = numberParts(read.number)
    const [bh, bt] = numberParts(card.number ?? '')
    if (ah && ah === bh) {
      score += 12
      if (at && at === bt) score += 3
    } else if (ah && bh) score -= 4
  }
  const code = (read.set_code ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  if (code) {
    const mine = (card.set.code ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    const setName = card.set.name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    if (mine === code || setName.startsWith(code)) score += 8
  }
  if (read.set_name) {
    const stop = new Set(['the', 'of', 'and', 'pokemon', 'pokémon', 'card', 'cards', 'tcg', 'a', 'an', 's'])
    const wanted = new Set(foldTokens(coreName(read.set_name)).filter((t) => !stop.has(t)))
    const have = new Set(foldTokens(card.set.name))
    if (wanted.size) score += (6 * [...wanted].filter((t) => have.has(t)).length) / wanted.size
  }
  const nameTokens = foldTokens(read.name).filter((t) => t.length > 1 || t === 'v')
  if (nameTokens.length) {
    const have = new Set(foldTokens(card.name))
    score += (6 * nameTokens.filter((t) => have.has(t)).length) / nameTokens.length
  }
  if (read.rarity && card.rarity && (card.rarity.toLowerCase().includes(read.rarity.toLowerCase()) || read.rarity.toLowerCase().includes(card.rarity.toLowerCase()))) score += 2
  if (readIsJapanese(read) === (card.set.series === 'Japan')) score += 1.5
  return score
}

class ScanStore extends Observable {
  photos: ScanPhoto[] = []
  cards = new Map<string, ScanCard>()
  selection: ScanSelection
  private running = 0
  private images = new Map<string, HTMLImageElement>()

  get allCards(): ScanCard[] {
    return this.photos.flatMap((p) => p.cardIDs.map((id) => this.cards.get(id)).filter((c): c is ScanCard => !!c))
  }

  get busy() { return this.photos.some((p) => statusBusy(p.status)) }

  get selectedCard() {
    return this.selection && 'card' in this.selection ? this.cards.get(this.selection.card) : undefined
  }

  get selectedPhoto() {
    if (!this.selection) return undefined
    if ('photo' in this.selection) { const id = this.selection.photo; return this.photos.find((p) => p.id === id) }
    const card = this.cards.get(this.selection.card)
    return card ? this.photos.find((p) => p.id === card.photoID) : undefined
  }

  select(selection: ScanSelection) {
    this.selection = selection
    this.changed()
  }

  async addFiles(files: { name: string; dataURL: string }[]) {
    for (const file of files) {
      try {
        const image = await loadImage(file.dataURL)
        const photo: ScanPhoto = {
          id: newID(),
          name: file.name.replace(/\.[^.]+$/, ''),
          source: scaled(image, 1568),
          preview: scaled(image, 240, 0.8),
          width: image.naturalWidth,
          height: image.naturalHeight,
          status: { kind: 'queued' },
          cardIDs: [],
          tokens: 0
        }
        this.images.set(photo.id, await loadImage(photo.source))
        this.photos = [photo, ...this.photos]
        if (!this.selection) this.selection = { photo: photo.id }
      } catch {}
    }
    sound.play('whoosh')
    this.changed()
    this.pump()
  }

  retry(id: string) {
    const photo = this.photos.find((p) => p.id === id)
    if (!photo) return
    for (const cardID of photo.cardIDs) this.cards.delete(cardID)
    this.patch(id, { cardIDs: [], notes: undefined, status: { kind: 'queued' } })
    this.pump()
  }

  remove(id: string) {
    const photo = this.photos.find((p) => p.id === id)
    if (!photo) return
    for (const cardID of photo.cardIDs) this.cards.delete(cardID)
    this.photos = this.photos.filter((p) => p.id !== id)
    this.images.delete(id)
    if (!this.selectedPhoto) this.selection = this.photos[0] ? { photo: this.photos[0].id } : undefined
    this.changed()
  }

  clear() {
    this.photos = this.photos.filter((p) => statusBusy(p.status))
    const keep = new Set(this.photos.flatMap((p) => p.cardIDs))
    for (const id of [...this.cards.keys()]) if (!keep.has(id)) this.cards.delete(id)
    this.selection = this.photos[0] ? { photo: this.photos[0].id } : undefined
    this.changed()
  }

  private patch(id: string, change: Partial<ScanPhoto>) {
    this.photos = this.photos.map((p) => (p.id === id ? { ...p, ...change } : p))
    this.changed()
  }

  private patchCard(id: string, change: Partial<ScanCard>) {
    const card = this.cards.get(id)
    if (!card) return
    this.cards.set(id, { ...card, ...change })
    this.changed()
  }

  private pump() {
    while (this.running < 2) {
      const next = [...this.photos].reverse().find((p) => p.status.kind === 'queued')
      if (!next) break
      this.patch(next.id, { status: { kind: 'reading' } })
      this.running += 1
      this.identify(next.id).finally(() => {
        this.running -= 1
        this.pump()
      })
    }
  }

  private async identify(id: string) {
    const photo = this.photos.find((p) => p.id === id)
    if (!photo) return
    try {
      const result = await claude.identify(photo.source.split(',')[1])
      if (!this.photos.some((p) => p.id === id)) return
      if (!result.cards.length) {
        this.patch(id, { notes: result.photoNotes, tokens: result.tokens, status: { kind: 'failed', message: result.photoNotes ? `No cards found: ${result.photoNotes}` : 'No Pokémon cards found in this photo.' } })
        sound.play('error')
        return
      }
      const image = this.images.get(id)
      const ids: string[] = []
      for (const read of result.cards) {
        const card: ScanCard = { id: newID(), photoID: id, read, crop: image ? crop(image, read.bounding_box) : undefined, candidates: [], matching: true, actions: new Set() }
        this.cards.set(card.id, card)
        ids.push(card.id)
      }
      this.patch(id, { notes: result.photoNotes, tokens: result.tokens, cardIDs: ids, status: { kind: 'matching' } })
      if (ids.length === 1 && this.selection && 'photo' in this.selection && this.selection.photo === id) this.selection = { card: ids[0] }
      await Promise.all(ids.map((cardID) => this.match(cardID)))
      this.patch(id, { status: { kind: 'done' } })
      sound.play('success')
    } catch (error: any) {
      this.patch(id, { status: { kind: 'failed', message: error?.message ?? String(error) } })
      sound.play('error')
    }
  }

  async match(cardID: string, override?: string) {
    const scan = this.cards.get(cardID)
    if (!scan) return
    this.patchCard(cardID, { matching: true })
    const read = scan.read
    let options = standardOptions()
    if (readIsJapanese(read)) options.language = 'japanese'
    else if ((read.language ?? '').toLowerCase().includes('english')) options.language = 'english'
    options.kind = read.is_sealed_product ? 'sealed' : 'cards'
    let queries: string[]
    if (override?.trim()) {
      queries = [override]
      options = standardOptions()
    } else {
      const number = (read.number ?? '').trim()
      queries = [read.search_query ?? '', number ? `${read.name} ${number}` : '', read.name]
    }
    const seen = new Set<string>()
    queries = queries.map((q) => q.trim()).filter((q) => q && !seen.has(q.toLowerCase()) && (seen.add(q.toLowerCase()), true))
    const pool: RemoteCard[] = []
    for (const query of queries) {
      try {
        const [, page] = await search(query, { limit: 36, options })
        for (const card of page.data) if (!pool.some((c) => c.id === card.id)) pool.push(card)
      } catch { continue }
      if (!override && pool.length && Math.max(...pool.map((c) => scoreMatch(c, read))) >= 18) break
    }
    const ranked = override ? pool : pool
      .map((card, offset) => ({ card, value: scoreMatch(card, read) - offset * 0.01 }))
      .sort((a, b) => b.value - a.value)
      .map((x) => x.card)
    this.patchCard(cardID, { candidates: ranked.slice(0, 18), chosenID: ranked[0]?.id, matching: false })
  }

  choose(card: RemoteCard, cardID: string) {
    const scan = this.cards.get(cardID)
    if (!scan) return
    const candidates = scan.candidates.some((c) => c.id === card.id) ? scan.candidates : [card, ...scan.candidates]
    this.patchCard(cardID, { candidates, chosenID: card.id })
    sound.play('select')
  }

  mark(cardID: string, action: string) {
    const scan = this.cards.get(cardID)
    if (!scan) return
    this.patchCard(cardID, { actions: new Set([...scan.actions, action]) })
  }

  spreadsheet(): string {
    const cell = (text?: string) => `"${(text ?? '').replace(/"/g, '""')}"`
    const lines = ['Photo,Position,Name,Printed name,Language,Set,Set code,Number,Rarity,Finish,Condition,Graded,Confidence,TCGplayer product,TCGplayer name,Market USD,Link']
    for (const photo of this.photos) for (const id of photo.cardIDs) {
      const card = this.cards.get(id)
      if (!card) continue
      const r = card.read
      const chosen = chosenCard(card)
      const price = scanPrice(card)
      lines.push([
        cell(photo.name), cell(r.position), cell(r.name), cell(r.name_printed), cell(r.language), cell(r.set_name), cell(r.set_code), cell(r.number), cell(r.rarity), cell(r.variant),
        cell(r.condition?.grade), cell(r.graded ? [r.graded.company, r.graded.grade].filter(Boolean).join(' ') : undefined), cell(r.confidence),
        cell(chosen?.id), cell(chosen?.name), cell(price !== undefined ? price.toFixed(2) : undefined), cell(chosen?.tcgplayer?.url)
      ].join(','))
    }
    return lines.join('\n')
  }
}

export const scans = new ScanStore()
