// Small helpers that keep the Windows app's data byte-compatible with the Swift apps.

/** Upper-case UUIDs, like Swift's UUID().uuidString, so sync keys match on every device. */
export function newID(): string {
  return crypto.randomUUID().toUpperCase()
}

/** ISO 8601 without fractional seconds — what Swift's .iso8601 date strategy writes and reads. */
export function isoDate(date: Date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function parseDate(text?: string | null): Date | undefined {
  if (!text) return undefined
  const time = Date.parse(text)
  return Number.isNaN(time) ? undefined : new Date(time)
}

export function time(text?: string | null): number {
  return parseDate(text)?.getTime() ?? 0
}

export function startOfDay(date: Date): Date {
  const copy = new Date(date)
  copy.setHours(0, 0, 0, 0)
  return copy
}

export function addDays(date: Date, days: number): Date {
  const copy = new Date(date)
  copy.setDate(copy.getDate() + days)
  return copy
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high)
}

/** Case-insensitive, accent-insensitive comparison like localizedCaseInsensitiveCompare. */
export function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base' })
}

export function foldTokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

export function shortDate(text?: string | Date | null): string {
  const date = text instanceof Date ? text : parseDate(text ?? undefined)
  if (!date) return ''
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export function shortDateTime(text?: string | null): string {
  const date = parseDate(text)
  if (!date) return ''
  return date.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** A tiny observable: classes call `changed()` and React re-renders through useStore. */
export class Observable {
  private listeners = new Set<() => void>()
  version = 0

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getVersion = () => this.version

  protected changed() {
    this.version += 1
    for (const listener of [...this.listeners]) listener()
  }
}

export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}
