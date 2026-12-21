import { build } from 'esbuild'
const number = parseInt(process.env.BUILD_NUMBER ?? '0', 10) || 0
await build({
  entryPoints: ['electron/main.ts', 'electron/preload.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron', 'serialport', '@serialport/*'],
  outdir: 'dist-electron',
  define: { __BUILD_NUMBER__: String(number) },
  logLevel: 'info'
})
