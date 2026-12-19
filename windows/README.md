# Emeralda Tracker for Windows

The Windows version of the Mac app in `../Sources`, built with Electron, React and TypeScript.
It reads and writes the same `library.json` format and syncs through the same Cloudflare server
(`../sync-server`), so a PC, a Mac and an iPhone share one collection.

- `src/engine/` — ports of the Swift engine: library rules, portfolio math, TCGplayer search and
  prices, price history, eBay/Fanatics/Goldin solds, Photo ID through Claude, sync, sounds.
- `src/ui/` — the screens, modelled on the Mac app.
- `electron/` — the window, encrypted secrets (Windows DPAPI), network access, the hidden eBay
  window, the phone photo page and the self-updater.

GitHub Actions (`.github/workflows/build-windows.yml`) typechecks, runs the engine tests and builds
`EmeraldaTracker-Setup.exe` on every push that touches `windows/`, then publishes it as a
`windows-N` release. The installed app checks those releases and updates itself.

Local work: `npm install`, `npm test`, `npm run build`, `npm run dist` (on Windows).
