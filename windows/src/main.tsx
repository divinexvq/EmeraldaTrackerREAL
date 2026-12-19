import { createRoot } from 'react-dom/client'
import { App } from './App'
import { pokemonNames, setCatalog } from './engine/catalog'
import { library } from './engine/library'
import { claude } from './engine/photoid'
import { session } from './engine/session'
import { settings } from './engine/settings'
import { sync } from './engine/sync'
import { updates } from './engine/updates'
import { listenForPhonePhotos } from './ui/PhotoID'
import './styles.css'

async function start() {
  await library.load()
  library.quoteFor = session.price
  library.captureSnapshot()
  if (library.loadError) session.showBanner(library.loadError, true)
  createRoot(document.getElementById('root')!).render(<App />)
  claude.load()
  sync.attach(library)
  updates.start()
  listenForPhonePhotos()
  settings.refreshRates()
  pokemonNames.load()
  setCatalog.all()
  window.addEventListener('focus', () => sync.syncSoon())
}

start()
