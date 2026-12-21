// Copies opencv.js next to index.html (public/), where the recognizer loads it the first time it's needed.
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const source = path.join(path.dirname(require.resolve('@techstark/opencv-js/package.json')), 'dist', 'opencv.js')
const target = path.join(process.cwd(), 'public', 'opencv.js')
mkdirSync(path.dirname(target), { recursive: true })
if (!existsSync(target) || statSync(target).size !== statSync(source).size) copyFileSync(source, target)
console.log('opencv.js ready')
