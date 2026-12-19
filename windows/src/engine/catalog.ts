import { bridge, DESKTOP_UA, getJSON } from './bridge'
import { foldTokens } from './util'

// SetCatalog.swift and PokemonNames.swift: every TCGplayer Pokémon set, and every species name.

export interface CatalogSet {
  name: string
  abbreviation: string
  releaseDate?: string
  japanese: boolean
}

export const SearchLexicon = {
  cardWords: new Set([
    'ex', 'gx', 'vmax', 'vstar', 'v', 'break', 'prime', 'lv', 'legend', 'star', 'delta', 'full', 'art', 'alt',
    'alternate', 'secret', 'rainbow', 'gold', 'shiny', 'holo', 'reverse', 'promo', 'trainer', 'energy',
    'supporter', 'item', 'stadium', 'tool', 'booster', 'box', 'pack', 'packs', 'elite', 'etb', 'tin', 'collection',
    'premium', 'bundle', 'deck', 'build', 'battle', 'league', 'special', 'illustration', 'rare', 'ultra',
    'hyper', 'double', 'radiant', 'amazing', 'character', 'japanese', 'english', 'sealed', 'first', 'edition',
    '1st', 'shadowless', 'unlimited', 'dark', 'light', 'team', 'rocket', 'mega', 'tera', 'stellar', 'ancient',
    'future', 'paldean', 'alolan', 'galarian', 'hisuian', 'shining', 'crystal', 'gym', 'leader', 'professor',
    'research', 'orders', 'boss', 'ball', 'poke', 'great', 'master', 'case', 'display', 'blister', 'figure',
    'pin', 'binder', 'sleeves', 'playmat', 'code', 'jumbo', 'oversized', 'stamped', 'staff', 'prerelease',
    'championship', 'world', 'worlds', 'trophy', 'cosmos', 'cracked', 'ice', 'galaxy', 'foil', 'normal',
    'black', 'white', 'red', 'blue', 'green', 'yellow', 'silver', 'ruby', 'sapphire', 'emerald', 'pearl',
    'diamond', 'platinum', 'heartgold', 'soulsilver', 'sun', 'moon', 'sword', 'shield', 'scarlet', 'violet'
  ]),
  japaneseWords: new Set(['japanese', 'jp', 'jpn', 'japan']),
  englishWords: new Set(['english', 'eng']),
  sealedWords: new Set(['sealed'])
}

const STOP = new Set(['the', 'of', 'and', 'pokemon', 'pokémon', 'card', 'cards', 'tcg', 'a', 'an', 's'])
const COMMON_CODES = new Set(['ex', 'gx', 'v', 'art', 'box', 'pop', 'pr', 'promo', 'set', 'sea', 'for', 'fan', 'red', 'ash', 'jp', 'en', 'the', 'tin', 'etb', 'sv', 'me', 'sm', 'xy', 'bw', 'dp', 'hs'])

export function coreName(name: string): string {
  const colon = name.indexOf(':')
  if (colon >= 0) return name.slice(colon + 1)
  const dash = name.indexOf(' - ')
  if (dash >= 0) return name.slice(dash + 3)
  return name
}

function prefixCode(name: string): string | undefined {
  const colon = name.indexOf(':')
  if (colon < 0) return undefined
  const code = name.slice(0, colon).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  if (code.length < 3 || !/\d/.test(code) || !/\p{L}/u.test(code)) return undefined
  return code
}

const isNumeric = (text: string) => /^\d+$/.test(text)

function longestRun(words: string[], query: string[]): string[] {
  let best: string[] = []
  for (let start = 0; start < words.length; start++) {
    for (let end = start + 1; end <= words.length; end++) {
      const slice = words.slice(start, end)
      if (slice.length <= best.length) continue
      for (let i = 0; i + slice.length <= query.length; i++) {
        if (slice.every((w, j) => query[i + j] === w)) { best = slice; break }
      }
    }
  }
  return best
}

interface Entry {
  set: CatalogSet
  meaningful: string[]
  prefixCode?: string
  abbreviation: string
}

export class SetIndex {
  entries: Entry[] = []
  tokenFrequency = new Map<string, number>()
  abbreviationFrequency = new Map<string, number>()

  constructor(sets: CatalogSet[]) {
    for (const set of sets) {
      const core = foldTokens(coreName(set.name))
      const meaningful = core.filter((t) => (t.length > 1 || isNumeric(t)) && !STOP.has(t))
      const abbreviation = set.abbreviation.toLowerCase()
      for (const token of new Set(meaningful)) this.tokenFrequency.set(token, (this.tokenFrequency.get(token) ?? 0) + 1)
      if (abbreviation) this.abbreviationFrequency.set(abbreviation, (this.abbreviationFrequency.get(abbreviation) ?? 0) + 1)
      this.entries.push({ set, meaningful, prefixCode: prefixCode(set.name), abbreviation })
    }
  }

  /** `raw` keeps the user's capitals so "MEW" can mean 151 while "mew" means the Pokémon. */
  match(tokens: string[], raw: string, language: 'all' | 'english' | 'japanese', pokemon: Set<string>): { sets: CatalogSet[]; consumed: Set<string> } {
    const present = new Set(tokens)
    const upper = new Set(raw.split(/[^\p{L}\p{N}]+/u).filter((t) => t && t === t.toUpperCase() && /\p{L}/u.test(t)))
    const scored: { entry: Entry; score: number; consumed: string[] }[] = []
    for (const entry of this.entries) {
      if (language === 'english' && entry.set.japanese) continue
      if (language === 'japanese' && !entry.set.japanese) continue
      const words = entry.meaningful
      let best = 0
      let used: string[] = []
      const numericOnly = words.length > 0 && words.every(isNumeric)
      const allPokemon = words.length > 0 && words.every((w) => pokemon.has(w))
      if (words.length && !numericOnly && !allPokemon && words.every((w) => present.has(w))) {
        best = 10 + words.length * 3
        used = words
      }
      if (entry.prefixCode && present.has(entry.prefixCode) && best < 9) {
        best = 9
        used = [entry.prefixCode]
      }
      const code = entry.abbreviation
      if (code && present.has(code) && best < 8 && (this.abbreviationFrequency.get(code) ?? 0) <= 3 && (code.length >= 3 || /\d/.test(code))) {
        const typedUpper = upper.has(entry.set.abbreviation) && entry.set.abbreviation.length >= 2
        const safe = !COMMON_CODES.has(code) && !pokemon.has(code) && !SearchLexicon.cardWords.has(code)
        if (typedUpper || safe) {
          best = 8
          used = [code]
        }
      }
      if (best < 5) {
        const run = longestRun(words, tokens)
        if (run.length >= 2 && !run.every((w) => pokemon.has(w))) {
          best = 5 + run.length
          used = run
        } else {
          const single = words.find((w) => present.has(w)
            && (this.tokenFrequency.get(w) ?? 99) <= 3
            && !pokemon.has(w)
            && !STOP.has(w)
            && (w.length >= 5 || (w.length >= 3 && isNumeric(w)))
            && !SearchLexicon.cardWords.has(w))
          if (single) {
            best = 4
            used = [single]
          }
        }
      }
      if (best > 0) scored.push({ entry, score: best, consumed: used })
    }
    if (!scored.length) return { sets: [], consumed: new Set() }
    const top = Math.max(...scored.map((s) => s.score))
    const winners = scored.filter((s) => s.score === top)
    if (winners.length > 8) return { sets: [], consumed: new Set() }
    const consumed = new Set<string>()
    for (const winner of winners) for (const word of winner.consumed) consumed.add(word)
    return { sets: winners.map((w) => w.entry.set), consumed }
  }
}

class SetCatalog {
  private sets: CatalogSet[] = []
  private index?: SetIndex
  private loadedAt = 0
  private loading?: Promise<CatalogSet[]>

  async all(): Promise<CatalogSet[]> {
    if (this.sets.length && Date.now() - this.loadedAt < 3 * 86400_000) return this.sets
    if (this.loading) return this.loading
    this.loading = (async () => {
      let disk: { date: number; sets: CatalogSet[] } | undefined
      try {
        const text = await bridge.readCache('sets.json')
        if (text) disk = JSON.parse(text)
      } catch {}
      if (disk && Date.now() - disk.date < 3 * 86400_000 && disk.sets.length) return disk.sets
      const fresh = await SetCatalog.fetchAll()
      if (fresh?.length) {
        await bridge.writeCache('sets.json', JSON.stringify({ date: Date.now(), sets: fresh })).catch(() => undefined)
        return fresh
      }
      return disk?.sets ?? []
    })()
    const result = await this.loading
    this.loading = undefined
    if (result.length) {
      this.sets = result
      this.index = new SetIndex(result)
      this.loadedAt = Date.now()
    }
    return result
  }

  async matcher(): Promise<SetIndex | undefined> {
    await this.all()
    return this.index
  }

  async suggestions(text: string, limit = 4): Promise<CatalogSet[]> {
    const folded = foldTokens(text).join(' ')
    if (folded.length < 2) return []
    const list = await this.all()
    const scored: [CatalogSet, number][] = []
    for (const set of list) {
      const name = foldTokens(set.name).join(' ')
      const core = foldTokens(coreName(set.name)).join(' ')
      if (set.abbreviation.toLowerCase() === folded) scored.push([set, 0])
      else if (core.startsWith(folded)) scored.push([set, 1])
      else if (name.includes(folded)) scored.push([set, 2])
    }
    return scored
      .sort((a, b) => (a[1] !== b[1] ? a[1] - b[1] : (b[0].releaseDate ?? '').localeCompare(a[0].releaseDate ?? '')))
      .slice(0, limit)
      .map((s) => s[0])
  }

  private static async fetchAll(): Promise<CatalogSet[] | undefined> {
    const [english, japanese] = await Promise.all([SetCatalog.fetch(3, false), SetCatalog.fetch(85, true)])
    if (!english && !japanese) return undefined
    return [...(english ?? []), ...(japanese ?? [])]
  }

  private static async fetch(category: number, japanese: boolean): Promise<CatalogSet[] | undefined> {
    try {
      const { status, data } = await getJSON<{ results?: { name?: string; abbreviation?: string; releaseDate?: string }[] }>({
        url: `https://mpapi.tcgplayer.com/v2/Catalog/SetNames?categoryId=${category}`,
        headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
        timeout: 20000
      })
      if (status !== 200 || !data) return undefined
      return (data.results ?? [])
        .filter((row) => row.name)
        .map((row) => ({ name: row.name!, abbreviation: row.abbreviation ?? '', releaseDate: row.releaseDate?.slice(0, 10), japanese }))
    } catch {
      return undefined
    }
  }
}

export const setCatalog = new SetCatalog()

// MARK: Pokémon names

class PokemonNames {
  englishNames: string[] = []
  englishTokens = new Set<string>()
  private loading?: Promise<void>

  load(): Promise<void> {
    if (!this.loading) {
      this.loading = (async () => {
        try {
          const response = await fetch('./PokemonNames.json')
          const table = (await response.json()) as { english: string[] }
          this.englishNames = table.english.filter(Boolean)
          for (const name of this.englishNames) for (const token of foldTokens(name)) if (token.length >= 3) this.englishTokens.add(token)
        } catch {}
      })()
    }
    return this.loading
  }
}

export const pokemonNames = new PokemonNames()

/** Edit distance with an early exit once it passes `limit`. */
export function editDistance(a: string, b: string, limit = Number.MAX_SAFE_INTEGER): number {
  const left = [...a]
  const right = [...b]
  if (Math.abs(left.length - right.length) > limit) return limit + 1
  if (!left.length) return right.length
  if (!right.length) return left.length
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i)
  let current = new Array(right.length + 1).fill(0)
  for (let i = 1; i <= left.length; i++) {
    current[0] = i
    let rowBest = current[0]
    for (let j = 1; j <= right.length; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
      rowBest = Math.min(rowBest, current[j])
    }
    if (rowBest > limit) return limit + 1
    ;[previous, current] = [current, previous]
  }
  return previous[right.length]
}
