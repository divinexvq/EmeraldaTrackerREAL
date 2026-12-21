import { expect, test } from 'vitest'
import { fitToCardSize } from '../src/engine/recognizer'
test('grows an inner frame to a full card, keeps a full card', () => {
  const ppm = 300 / 25.4
  const W = 63 * ppm, H = 88 * ppm
  const full: any = [[100, 100], [100 + W, 100], [100 + W, 100 + H], [100, 100 + H]]
  expect(fitToCardSize(full, ppm)).toBe(full)
  const inner: any = [[100 + 40, 100 + 60], [100 + W - 40, 100 + 60], [100 + W - 40, 100 + H - 60], [100 + 40, 100 + H - 60]]
  const out = fitToCardSize(inner, ppm)
  out.forEach((p, i) => { expect(p[0]).toBeCloseTo(full[i][0], 3); expect(p[1]).toBeCloseTo(full[i][1], 3) })
})
