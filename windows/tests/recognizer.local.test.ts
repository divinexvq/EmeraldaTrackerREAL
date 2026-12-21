// Local check of the offline recognizer on synthetic table photos (skipped when the files aren't there).
import { existsSync, readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import jpeg from 'jpeg-js'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const DIR = '/tmp/rt'
const have = existsSync(`${DIR}/card-index.bin.deflate`) && existsSync(`${DIR}/photo0.jpg`)

class FakeImageData { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} }
;(globalThis as any).ImageData = FakeImageData

vi.mock('../src/engine/bridge', () => ({
  bridge: {
    onCardIndexStatus() {},
    async loadCardIndex() {
      return { index: new Uint8Array(inflateRawSync(readFileSync(`${DIR}/card-index.bin.deflate`))), catalog: inflateRawSync(readFileSync(`${DIR}/card-catalog.json.deflate`)).toString(), info: {} }
    },
    async fetchImage(url: string) {
      const id = /product\/(\d+)_/.exec(url)?.[1]
      const file = id && (globalThis as any).localPictures?.[id]
      if (!file) throw new Error('offline')
      return 'data:image/jpeg;base64,' + readFileSync(file).toString('base64')
    }
  }
}))

describe.skipIf(!have)('offline recognizer', () => {
  beforeAll(async () => {
    const recognizer = await import('../src/engine/recognizer')
    const { createRequire } = await import('node:module')
    recognizer.setCVLoader(async () => {
      return recognizer.waitForRuntime(createRequire(import.meta.url)('@techstark/opencv-js'))
    })
    await recognizer.cardIndex.load()
    recognizer.setImageDecoder(async (url) => {
      const raw = jpeg.decode(Buffer.from(url.split(',')[1], 'base64'), { useTArray: true })
      return new FakeImageData(new Uint8ClampedArray(raw.data), raw.width, raw.height) as unknown as ImageData
    })
  })
  it('finds and identifies cards in table photos', async () => {
    const recognizer = await import('../src/engine/recognizer')
    const { cardIndex, findCards, warpCard, plainView, groupOutlines } = recognizer
    const { fingerprint, rotate180 } = await import('../src/engine/fingerprint')
    const t = Date.now()
    await cardIndex.load()
    console.log('index', Date.now() - t, 'ms', cardIndex.state, cardIndex.message)
    expect(cardIndex.count).toBeGreaterThan(50000)
    const expected = [['Charizard ex', '125'], ['Charizard ex', '223'], ['', '15'], ['', '66'], ['Chansey', '3']]
    const top: string[] = []
    for (let k = 0; k < 5; k++) {
      const raw = jpeg.decode(readFileSync(`${DIR}/photo${k}.jpg`), { useTArray: true })
      const image = new FakeImageData(new Uint8ClampedArray(raw.data), raw.width, raw.height) as unknown as ImageData
      const t0 = Date.now()
      const found = await findCards(image, 3)
      const groups = groupOutlines(found)
      const views = groups.length ? await Promise.all(groups[0].map((q) => warpCard(image, q))) : [await plainView(image)]
      const short = cardIndex.shortlist(views.flatMap((v) => [fingerprint(v), fingerprint(rotate180(v))]), 12)
      expect(groups.length).toBeLessThanOrEqual(1)
      const names = short.slice(0, 5).map((s) => { const c = cardIndex.cards.get(s.id)!; return `${c.name} ${c.set} ${c.number} (${s.hash.toFixed(0)})` })
      top.push(cardIndex.cards.get(short[0].id)!.number)
      console.log(`photo${k}: ${found.length} found, ${groups.length} cards, q=${found[0]?.quality.toFixed(2)}, ${Date.now() - t0} ms\n  ` + names.join('\n  '))
    }
    expect(top.map((n) => n.split('/')[0].replace(/^0+/, ''))).toEqual(['125', '223', '15', '66', '4'])
  }, 120000)

  it('splits a photo of three cards into three', async () => {
    const recognizer = await import('../src/engine/recognizer')
    const raw = jpeg.decode(readFileSync(`${DIR}/multi.jpg`), { useTArray: true })
    const image = new FakeImageData(new Uint8ClampedArray(raw.data), raw.width, raw.height) as unknown as ImageData
    const found = await recognizer.findCards(image, 12)
    for (const f of found) console.log(f.quality.toFixed(3), JSON.stringify(f.corners.map((p) => p.map(Math.round))))
    const groups = recognizer.groupOutlines(found)
    const { fingerprint } = await import('../src/engine/fingerprint')
    const got: string[] = []
    for (const g of groups) {
      const v = await recognizer.warpCard(image, g[0])
      got.push(recognizer.cardIndex.cards.get(recognizer.cardIndex.shortlist([fingerprint(v)], 1)[0].id)!.name)
    }
    console.log(got)
    expect(got).toEqual(['Decidueye ex', 'Tyranitar ex', 'Charizard'])
  }, 120000)

  it('confirms the match with feature points when the picture is available', async () => {
    const recognizer = await import('../src/engine/recognizer')
    const pics = '/mnt/user-data/uploads/scanner files/Card Identifier/data/images/'
    const find = (name: string, number: string, set: string) => [...recognizer.cardIndex.cards.values()].find((c) => c.name.startsWith(name) && c.number.startsWith(number) && c.set.includes(set))!.id
    ;(globalThis as any).localPictures = { [find('Charizard ex', '125', 'Obsidian')]: pics + 'sv3/sv3-125.jpg', [find('Charizard ex', '125', 'Prize Pack')]: pics + 'sv3/sv3-223.jpg' }
    const raw = jpeg.decode(readFileSync(`${DIR}/photo0.jpg`), { useTArray: true })
    const image = new FakeImageData(new Uint8ClampedArray(raw.data), raw.width, raw.height) as unknown as ImageData
    const t0 = Date.now()
    const cards = await recognizer.identifyPhoto(image)
    const top = cards[0].matches[0]
    console.log(Date.now() - t0, 'ms', cards[0].matches.slice(0, 3).map((m) => `${m.card.name} ${m.card.set} inliers ${m.inliers} score ${m.score.toFixed(0)} ${m.confidence}`))
    expect(top.card.set).toContain('Obsidian')
    expect(top.inliers).toBeGreaterThan(40)
    expect(top.confidence).toBe('high')
  }, 120000)
})
