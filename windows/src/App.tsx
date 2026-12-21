import { useEffect } from 'react'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { library } from './engine/library'
import { SECTIONS } from './engine/models'
import { session } from './engine/session'
import { settings } from './engine/settings'
import { useStores } from './ui/common'
import { Inspector } from './ui/Inspector'
import { Inventory } from './ui/Inventory'
import { BundleColumn, TradeColumn } from './ui/Panels'
import { Labels, PriceLabelSheet } from './ui/Labels'
import { labels } from './engine/labelstore'
import { Listings } from './ui/Listings'
import { PhotoID } from './ui/PhotoID'
import { Portfolio } from './ui/Portfolio'
import { Research } from './ui/Research'
import { Sales, Shows, StartShowSheet } from './ui/SalesShows'
import { AddLotSheet, RemoveSheet, SellSheet, SettingsSheet } from './ui/Sheets'
import { Sidebar } from './ui/Sidebar'

export function App() {
  useStores(library, session, labels)

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!event.ctrlKey) return
      const index = parseInt(event.key, 10)
      if (index >= 1 && index <= SECTIONS.length && !event.shiftKey) {
        event.preventDefault()
        session.go(SECTIONS[index - 1].id)
      } else if (event.key.toLowerCase() === 'f' && !event.shiftKey) {
        event.preventDefault()
        session.update((s) => { s.section = 'research'; s.focusSearchToken += 1 })
      } else if (event.key.toLowerCase() === 'm' && event.shiftKey) {
        event.preventDefault()
        settings.set('soundOn', !settings.soundOn)
      } else if (event.key === ',') {
        event.preventDefault()
        session.set('settingsOpen', true)
      } else if (event.key.toLowerCase() === 'r' && !event.shiftKey) {
        event.preventDefault()
        session.refreshAll()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const showsTrade = session.tradeOpen && (session.section === 'inventory' || session.section === 'research')
  const showsBundle = session.bundleOpen && session.section === 'research' && !session.tradeOpen
  const showsPreview = !showsTrade && session.section === 'inventory' && !!session.selectedLotID && library.lots.some((l) => l.id === session.selectedLotID)
  const showsDocked = !showsTrade && !showsBundle && (
    (session.section === 'sold' && !!session.selectedSaleID && library.sales.some((s) => s.id === session.selectedSaleID))
    || (session.section === 'research' && !!session.selectedCard)
  )

  const screen = {
    portfolio: <Portfolio />,
    inventory: <Inventory />,
    sold: <Sales />,
    shows: <Shows />,
    research: <Research />,
    photo: <PhotoID />,
    labels: <Labels />,
    listings: <Listings />
  }[session.section]

  return (
    <div className="app">
      <div className="titlebar" />
      <Sidebar />
      {showsTrade && <TradeColumn />}
      {showsTrade && <div className="divider-v" />}
      <main className="main">
        <div key={session.section} style={{ display: 'contents' }}>{screen}</div>
        {session.banner && (
          <div className={`banner ${session.banner.isError ? 'error' : ''}`} key={session.banner.text} onClick={() => session.set('banner', undefined)}>
            {session.banner.isError ? <AlertTriangle size={16} color="var(--down)" /> : <CheckCircle2 size={16} color="var(--gold)" />}
            <span>{session.banner.text}</span>
          </div>
        )}
        {showsPreview && <Inspector floating />}
      </main>
      {showsBundle && <><div className="divider-v" /><BundleColumn /></>}
      {showsDocked && <Inspector />}
      {session.addRequest && <AddLotSheet key={session.addRequest.id} />}
      {session.sellLotID && <SellSheet key={session.sellLotID} />}
      {session.removeLotID && <RemoveSheet key={session.removeLotID} />}
      {session.startShowSheet && <StartShowSheet />}
      {session.settingsOpen && <SettingsSheet />}
      {labels.request && <PriceLabelSheet key={labels.request.items.length + labels.request.items[0]?.title} items={labels.request.items} allowSku={labels.request.allowSku} onClose={() => labels.ask([], false)} />}
    </div>
  )
}
