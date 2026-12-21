import { describe, expect, it } from 'vitest'
import { encodeBarcode } from '../src/engine/barcodes'
import cases from './barcodes.json'

describe('barcodes match python-barcode (Card Identifier)', () => {
  for (const c of cases) {
    it(`${c.format} ${c.data}`, () => {
      const got = encodeBarcode(c.format, c.data)!
      expect(got.modules).toBe(c.modules)
    })
  }
})
