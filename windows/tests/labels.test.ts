import { describe, expect, it } from 'vitest'
import { buildRaster, fillPlaceholders, importDesigns } from '../src/engine/labels'
import cases from './raster.json'
import { existsSync, readFileSync } from 'node:fs'
const SETTINGS = '/mnt/user-data/uploads/scanner files/Card Identifier/data/settings.json'

describe('label raster matches labels.py build_raster', () => {
  for (const c of cases) {
    it(`${c.W} dots, flip ${c.flip}`, () => {
      const bits = new Uint8Array(Buffer.from(c.bits, 'base64'))
      const got = Buffer.from(buildRaster({ W: c.W, H: 96, bits }, c.flip, c.tail)).toString('base64')
      expect(got).toBe(c.raster)
    })
  }
  it('fills placeholders and leaves unknown ones', () => {
    expect(fillPlaceholders('{price} {name} {nope}', { price: '$5', name: 'Pikachu' })).toBe('$5 Pikachu {nope}')
  })
  it.skipIf(!existsSync(SETTINGS))("reads Trevor's Card Identifier settings", () => {
    const text = readFileSync(SETTINGS, 'utf8')
    const got = importDesigns(text)
    expect(got.priceTemplate?.lenMm).toBe(29)
    expect(Object.keys(got.designs).length).toBeGreaterThanOrEqual(4)
  })
})
