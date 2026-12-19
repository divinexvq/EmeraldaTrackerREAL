import { settings } from './settings'

// SoundFX.swift: the same short synthesized sounds, rendered once into Web Audio buffers.

export type Effect = 'tap' | 'press' | 'select' | 'toggle' | 'coin' | 'sale' | 'success' | 'notify' | 'error' | 'whoosh' | 'refresh' | 'pop'
export const EFFECTS: Effect[] = ['select', 'coin', 'sale', 'success', 'refresh', 'error']

interface Note { start: number; frequency: number; length: number; gain: number; decay: number; glide?: number; bell?: boolean }

function design(effect: Effect): { notes: Note[]; noise?: { start: number; length: number; gain: number; bright: number } } {
  switch (effect) {
    case 'tap': return { notes: [{ start: 0, frequency: 1850, length: 0.05, gain: 0.16, decay: 70 }] }
    case 'press': return { notes: [{ start: 0, frequency: 740, length: 0.08, gain: 0.18, decay: 45 }, { start: 0, frequency: 1480, length: 0.06, gain: 0.07, decay: 60 }] }
    case 'select': return { notes: [{ start: 0, frequency: 1320, length: 0.07, gain: 0.13, decay: 50, glide: 900 }] }
    case 'toggle': return { notes: [{ start: 0, frequency: 880, length: 0.05, gain: 0.12, decay: 60 }, { start: 0.045, frequency: 1175, length: 0.07, gain: 0.12, decay: 50 }] }
    case 'coin': return { notes: [{ start: 0, frequency: 987.8, length: 0.08, gain: 0.2, decay: 30, bell: true }, { start: 0.075, frequency: 1318.5, length: 0.38, gain: 0.22, decay: 9, bell: true }] }
    case 'sale': return {
      noise: { start: 0, length: 0.05, gain: 0.1, bright: 0.85 },
      notes: [
        { start: 0.03, frequency: 1567.98, length: 0.5, gain: 0.18, decay: 8, bell: true },
        { start: 0.03, frequency: 2093.0, length: 0.45, gain: 0.12, decay: 9, bell: true },
        { start: 0.11, frequency: 2637.0, length: 0.4, gain: 0.08, decay: 10, bell: true }
      ]
    }
    case 'success': return { notes: [
      { start: 0, frequency: 1046.5, length: 0.25, gain: 0.15, decay: 14, bell: true },
      { start: 0.07, frequency: 1318.5, length: 0.25, gain: 0.15, decay: 14, bell: true },
      { start: 0.14, frequency: 1568.0, length: 0.42, gain: 0.16, decay: 9, bell: true }
    ] }
    case 'notify': return { notes: [{ start: 0, frequency: 1174.7, length: 0.18, gain: 0.12, decay: 18, bell: true }, { start: 0.06, frequency: 1568.0, length: 0.26, gain: 0.11, decay: 14, bell: true }] }
    case 'error': return { notes: [{ start: 0, frequency: 392, length: 0.14, gain: 0.18, decay: 18 }, { start: 0.11, frequency: 311.1, length: 0.24, gain: 0.18, decay: 12 }] }
    case 'whoosh': return { noise: { start: 0, length: 0.2, gain: 0.07, bright: 0.25 }, notes: [{ start: 0, frequency: 240, length: 0.18, gain: 0.05, decay: 16, glide: 900 }] }
    case 'refresh': return { notes: [{ start: 0, frequency: 660, length: 0.3, gain: 0.1, decay: 10, glide: 1400 }, { start: 0.12, frequency: 1760, length: 0.3, gain: 0.1, decay: 12, bell: true }] }
    case 'pop': return { notes: [{ start: 0, frequency: 520, length: 0.07, gain: 0.14, decay: 40, glide: 2600 }] }
  }
}

function render(effect: Effect, rate: number): Float32Array {
  const { notes, noise } = design(effect)
  const total = Math.max(...notes.map((n) => n.start + n.length), noise ? noise.start + noise.length : 0) + 0.02
  const out = new Float32Array(Math.ceil(total * rate))
  for (const note of notes) {
    const first = Math.floor(note.start * rate)
    const length = Math.floor(note.length * rate)
    let p1 = 0, p2 = 0, p3 = 0
    for (let i = 0; i < length; i++) {
      const index = first + i
      if (index >= out.length) break
      const t = i / rate
      const envelope = Math.min(1, t / 0.004) * Math.min(1, (length - i) / (0.01 * rate)) * Math.exp(-note.decay * t)
      const frequency = note.frequency + (note.glide ?? 0) * t
      p1 += (2 * Math.PI * frequency) / rate
      let value = Math.sin(p1)
      if (note.bell) {
        p2 += (2 * Math.PI * frequency * 2.756) / rate
        p3 += (2 * Math.PI * frequency * 5.404) / rate
        value += 0.28 * Math.sin(p2) * Math.exp(-note.decay * 2 * t) + 0.12 * Math.sin(p3) * Math.exp(-note.decay * 3 * t)
      }
      out[index] += value * envelope * note.gain
    }
  }
  if (noise) {
    let state = 0x9e3779b9 >>> 0
    let low = 0
    const first = Math.floor(noise.start * rate)
    const length = Math.floor(noise.length * rate)
    for (let i = 0; i < length; i++) {
      const index = first + i
      if (index >= out.length) break
      state ^= state << 13; state >>>= 0
      state ^= state >>> 17
      state ^= state << 5; state >>>= 0
      const white = (state / 0xffffffff) * 2 - 1
      low += (white - low) * noise.bright
      const t = i / rate
      const envelope = Math.min(1, t / 0.01) * Math.sin((Math.PI * i) / length)
      out[index] += low * envelope * noise.gain
    }
  }
  return out
}

class SoundFX {
  private context?: AudioContext
  private buffers = new Map<Effect, AudioBuffer>()
  private last = new Map<Effect, number>()

  play(effect: Effect) {
    if (!settings.soundOn) return
    this.preview(effect)
  }

  preview(effect: Effect) {
    try {
      const now = performance.now()
      if (now - (this.last.get(effect) ?? 0) < 45) return
      this.last.set(effect, now)
      this.context ??= new AudioContext()
      let buffer = this.buffers.get(effect)
      if (!buffer) {
        const samples = render(effect, this.context.sampleRate)
        buffer = this.context.createBuffer(1, samples.length, this.context.sampleRate)
        buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0)
        this.buffers.set(effect, buffer)
      }
      const source = this.context.createBufferSource()
      const gain = this.context.createGain()
      gain.gain.value = Math.max(0, Math.min(1, settings.volume))
      source.buffer = buffer
      source.connect(gain).connect(this.context.destination)
      source.start()
    } catch {}
  }
}

export const sound = new SoundFX()
