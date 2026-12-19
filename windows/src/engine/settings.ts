import { bridge, getJSON } from './bridge'
import { clamp, Observable } from './util'

// Preferences that the Mac keeps in UserDefaults. They are per-device, like on the Mac.

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch {}
}

export const CURRENCIES = [
  { code: 'USD', name: 'US Dollar' },
  { code: 'AUD', name: 'Australian Dollar' },
  { code: 'EUR', name: 'Euro' },
  { code: 'GBP', name: 'British Pound' },
  { code: 'CAD', name: 'Canadian Dollar' },
  { code: 'NZD', name: 'New Zealand Dollar' },
  { code: 'JPY', name: 'Japanese Yen' },
  { code: 'SGD', name: 'Singapore Dollar' },
  { code: 'CHF', name: 'Swiss Franc' }
]

class Settings extends Observable {
  currency: string = read('PokemonTracker.currency', 'USD')
  rates: Record<string, number> = { USD: 1, ...read<Record<string, number>>('PokemonTracker.fxRates', {}) }
  rateDate: string = read('PokemonTracker.fxDate', '')
  listMarkup: number = clamp(read('PokemonTracker.listMarkup', 10), -50, 300)
  tradePercent: number = clamp(read('PokemonTracker.tradePercent', 80), 0, 300)
  bundlePercent: number = clamp(read('PokemonTracker.bundlePercent', 80), 0, 300)
  curveMode: 'sinceAdded' | 'marketMoves' = read('PokemonTracker.curveMode', 'sinceAdded')
  historyRange: 'month' | 'quarter' | 'semi-annual' | 'annual' = read('PokemonTracker.cardHistoryRange', 'quarter')
  searchGrid: boolean = read('PokemonTracker.searchGrid', true)
  photoModel: string = read('PokemonTracker.photoModel', 'claude-sonnet-5-5')
  soundOn: boolean = read('PokemonTracker.soundOn', true)
  volume: number = read('PokemonTracker.volume', 0.7)
  recentSearches: string[] = read('PokemonTracker.recentSearches', [])

  set<K extends keyof Settings>(key: K, value: Settings[K]) {
    if (this[key] === value) return
    ;(this as any)[key] = value
    const storage: Record<string, string> = {
      currency: 'PokemonTracker.currency',
      listMarkup: 'PokemonTracker.listMarkup',
      tradePercent: 'PokemonTracker.tradePercent',
      bundlePercent: 'PokemonTracker.bundlePercent',
      curveMode: 'PokemonTracker.curveMode',
      historyRange: 'PokemonTracker.cardHistoryRange',
      searchGrid: 'PokemonTracker.searchGrid',
      photoModel: 'PokemonTracker.photoModel',
      soundOn: 'PokemonTracker.soundOn',
      volume: 'PokemonTracker.volume',
      recentSearches: 'PokemonTracker.recentSearches'
    }
    const name = storage[key as string]
    if (name) write(name, value)
    this.changed()
  }

  setPercent(key: 'listMarkup' | 'tradePercent' | 'bundlePercent', value: number) {
    const range = key === 'listMarkup' ? [-50, 300] : [0, 300]
    this.set(key, clamp(value, range[0], range[1]))
  }

  get displayCode(): string {
    return this.currency === 'USD' || this.rates[this.currency] ? this.currency : 'USD'
  }

  get currencyWarning(): string | undefined {
    if (this.currency === 'USD' || this.rates[this.currency]) return undefined
    return "Exchange rates haven't loaded. Amounts are still in USD."
  }

  rate(code = this.displayCode): number {
    return this.rates[code] ?? 1
  }

  fromUSD(usd: number, code = this.displayCode): number {
    return usd * this.rate(code)
  }

  toUSD(amount: number, code = this.displayCode): number {
    const multiplier = this.rate(code)
    return multiplier > 0 ? amount / multiplier : amount
  }

  async refreshRates() {
    const targets = CURRENCIES.map((c) => c.code).filter((c) => c !== 'USD').join(',')
    try {
      const { status, data } = await getJSON<{ date: string; rates: Record<string, number> }>({
        url: `https://api.frankfurter.app/latest?from=USD&to=${targets}`,
        headers: { Accept: 'application/json' },
        timeout: 20000
      })
      if (status < 200 || status >= 300 || !data?.rates) return
      this.rates = { ...data.rates, USD: 1 }
      this.rateDate = data.date
      write('PokemonTracker.fxRates', this.rates)
      write('PokemonTracker.fxDate', data.date)
      this.changed()
    } catch {}
  }

  rememberSearch(text: string) {
    if (text.length < 2) return
    const list = [text, ...this.recentSearches.filter((item) => item.toLowerCase() !== text.toLowerCase())].slice(0, 12)
    this.set('recentSearches', list)
  }
}

export const settings = new Settings()

// MARK: Money

const formatters = new Map<string, Intl.NumberFormat>()
function formatter(code: string, digits?: number): Intl.NumberFormat {
  const key = `${code}|${digits ?? ''}`
  let found = formatters.get(key)
  if (!found) {
    found = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: code,
      currencyDisplay: 'narrowSymbol',
      ...(digits !== undefined ? { minimumFractionDigits: digits, maximumFractionDigits: digits } : {})
    })
    formatters.set(key, found)
  }
  return found
}

export const Money = {
  usd(value: number): string {
    const code = settings.displayCode
    return formatter(code).format(settings.fromUSD(value, code))
  },
  signed(value: number): string {
    const code = settings.displayCode
    const body = formatter(code).format(Math.abs(settings.fromUSD(value, code)))
    if (value > 0.004) return '+' + body
    if (value < -0.004) return '−' + body
    return body
  },
  /** An amount already in the display currency. */
  display(amount: number, digits?: number): string {
    return formatter(settings.displayCode, digits).format(amount)
  },
  percent(ratio: number): string {
    const body = `${(Math.abs(ratio) * 100).toFixed(1)}%`
    if (ratio > 0.00005) return '+' + body
    if (ratio < -0.00005) return '−' + body
    return body
  },
  eur(value: number): string {
    return formatter('EUR').format(value)
  },
  symbol(): string {
    const parts = formatter(settings.displayCode).formatToParts(0)
    return parts.find((p) => p.type === 'currency')?.value ?? '$'
  }
}

export function tone(value: number): 'up' | 'down' | 'flat' {
  if (value > 0.004) return 'up'
  if (value < -0.004) return 'down'
  return 'flat'
}

export { bridge }
