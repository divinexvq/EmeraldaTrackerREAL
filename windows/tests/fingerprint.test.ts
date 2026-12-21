import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fingerprint } from '../src/engine/fingerprint'

const vectors = JSON.parse(readFileSync(new URL('../../card-index/vectors.json', import.meta.url), 'utf8'))

describe('fingerprint matches card-index/fingerprint.py', () => {
  for (const [i, v] of vectors.entries()) {
    it(`vector ${i} (${v.w} x ${v.h})`, () => {
      const data = new Uint8Array(Buffer.from(v.rgb, 'base64'))
      const got = Buffer.from(fingerprint({ width: v.w, height: v.h, data })).toString('hex')
      expect(got).toBe(v.fingerprint)
    })
  }
})
