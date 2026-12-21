// Barcodes for labels: CODE128, CODE39, EAN13, UPC (A) and ITF, as strings of modules ("1" = bar).
// Same symbols the Card Identifier draws with python-barcode; no quiet zone (the label adds its own space).

export type BarcodeFormat = 'CODE128' | 'CODE39' | 'EAN13' | 'UPC' | 'ITF'

export interface Barcode {
  modules: string
  text: string
}

const C128 = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
]

function widths(pattern: string): string {
  let out = ''
  for (let i = 0; i < pattern.length; i++) out += (i % 2 === 0 ? '1' : '0').repeat(Number(pattern[i]))
  return out
}

const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9'

function digitRun(text: string, from: number) {
  let n = 0
  while (isDigit(text[from + n])) n++
  return n
}

function code128(raw: string): Barcode | null {
  const text = [...raw].map((c) => (c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126 ? c : '?')).join('')
  if (!text) return null
  const codes: number[] = []
  let set: 'B' | 'C'
  let i = 0
  const lead = digitRun(text, 0)
  if (lead >= 4 || (lead === text.length && lead % 2 === 0)) { set = 'C'; codes.push(105) } else { set = 'B'; codes.push(104) }
  while (i < text.length) {
    if (set === 'C') {
      if (digitRun(text, i) >= 2) {
        codes.push(Number(text.slice(i, i + 2)))
        i += 2
      } else {
        codes.push(100) // to B
        set = 'B'
      }
    } else {
      const run = digitRun(text, i)
      if (run >= 4 && run % 2 === 0) {
        codes.push(99) // to C
        set = 'C'
      } else {
        codes.push(text.charCodeAt(i) - 32)
        i++
      }
    }
  }
  let sum = codes[0]
  for (let k = 1; k < codes.length; k++) sum += k * codes[k]
  codes.push(sum % 103, 106)
  return { modules: codes.map((c) => widths(C128[c])).join(''), text }
}

const C39_REF = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%'
const C39 = [
  '101000111011101', '111010001010111', '101110001010111', '111011100010101', '101000111010111',
  '111010001110101', '101110001110101', '101000101110111', '111010001011101', '101110001011101',
  '111010100010111', '101110100010111', '111011101000101', '101011100010111', '111010111000101',
  '101110111000101', '101010001110111', '111010100011101', '101110100011101', '101011100011101',
  '111010101000111', '101110101000111', '111011101010001', '101011101000111', '111010111010001',
  '101110111010001', '101010111000111', '111010101110001', '101110101110001', '101011101110001',
  '111000101010111', '100011101010111', '111000111010101', '100010111010111', '111000101110101',
  '100011101110101', '100010101110111', '111000101011101', '100011101011101', '100010001000101',
  '100010001010001', '100010100010001', '101000100010001'
]
const C39_EDGE = '100010111011101'

function code39(raw: string): Barcode | null {
  const text = raw.toUpperCase()
  if (!text || [...text].some((c) => !C39_REF.includes(c))) return null
  return { modules: [C39_EDGE, ...[...text].map((c) => C39[C39_REF.indexOf(c)]), C39_EDGE].join('0'), text }
}

const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011']
const EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111']
const EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100']
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL']

function eanCheck(digits: string): number {
  let sum = 0
  // weights 3,1,3,... from the right (the check digit's position excluded)
  for (let i = 0; i < digits.length; i++) sum += Number(digits[digits.length - 1 - i]) * (i % 2 === 0 ? 3 : 1)
  return (10 - (sum % 10)) % 10
}

function ean13(raw: string): Barcode | null {
  const d = raw.replace(/\D/g, '')
  if (d.length !== 12 && d.length !== 13) return null
  const body = d.slice(0, 12)
  const full = body + eanCheck(body)
  const parity = EAN_PARITY[Number(full[0])]
  let modules = '101'
  for (let i = 1; i <= 6; i++) modules += (parity[i - 1] === 'L' ? EAN_L : EAN_G)[Number(full[i])]
  modules += '01010'
  for (let i = 7; i <= 12; i++) modules += EAN_R[Number(full[i])]
  return { modules: modules + '101', text: full }
}

function upcA(raw: string): Barcode | null {
  const d = raw.replace(/\D/g, '')
  if (d.length !== 11 && d.length !== 12) return null
  const body = d.slice(0, 11)
  const full = body + eanCheck(body)
  let modules = '101'
  for (let i = 0; i < 6; i++) modules += EAN_L[Number(full[i])]
  modules += '01010'
  for (let i = 6; i < 12; i++) modules += EAN_R[Number(full[i])]
  return { modules: modules + '101', text: full }
}

const ITF = ['NNWWN', 'WNNNW', 'NWNNW', 'WWNNN', 'NNWNW', 'WNWNN', 'NWWNN', 'NNNWW', 'WNNWN', 'NWNWN']

function itf(raw: string): Barcode | null {
  let d = raw.replace(/\D/g, '')
  if (!d) return null
  if (d.length % 2) d = '0' + d
  let data = 'NnNn'
  for (let i = 0; i < d.length; i += 2) {
    for (let j = 0; j < 5; j++) data += ITF[Number(d[i])][j] + ITF[Number(d[i + 1])][j].toLowerCase()
  }
  data += 'WnN'
  const map: Record<string, string> = { W: '11111', w: '00000', N: '11', n: '00' }
  return { modules: [...data].map((c) => map[c]).join(''), text: d }
}

export function encodeBarcode(format: string, data: string): Barcode | null {
  switch (format) {
    case 'CODE39': return code39(data)
    case 'EAN13': return ean13(data)
    case 'UPC': return upcA(data)
    case 'ITF': return itf(data)
    default: return code128(data)
  }
}
