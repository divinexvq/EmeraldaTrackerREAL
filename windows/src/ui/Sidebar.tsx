import { ArrowDownCircle, Camera, ShoppingBag, Tag as TagIcon, LineChart, Layers, Play, Receipt, RefreshCw, Search, Settings as Gear, Square, Store, Volume2, VolumeX } from 'lucide-react'
import { library } from '../engine/library'
import { PortfolioMath, ShowMath } from '../engine/math'
import { SECTIONS, AppSection } from '../engine/models'
import { session } from '../engine/session'
import { CURRENCIES, Money, settings, tone } from '../engine/settings'
import { sound } from '../engine/sound'
import { updates } from '../engine/updates'
import { sameDay, time } from '../engine/util'
import { RollingMoney, useStores } from './common'

const ICONS: Record<AppSection, typeof LineChart> = {
  portfolio: LineChart,
  inventory: Layers,
  sold: Receipt,
  shows: Store,
  research: Search,
  photo: Camera,
  labels: TagIcon,
  listings: ShoppingBag
}

export function Sidebar() {
  useStores(library, session, settings, updates)
  const totals = PortfolioMath.totals(library.lots, library.sales, session.price)
  const previous = library.snapshots
    .filter((s) => !sameDay(new Date(time(s.date)), new Date()))
    .sort((a, b) => time(b.date) - time(a.date))[0]
  const change = previous ? totals.marketValue - previous.marketValue : undefined
  const ratio = previous && previous.marketValue > 0.009 ? (totals.marketValue - previous.marketValue) / previous.marketValue : undefined
  const show = library.activeShow
  const units = library.lots.reduce((s, l) => s + l.quantity, 0)
  const ready = updates.status.state === 'ready'

  return (
    <aside className="sidebar">
      <div className="brand">
        <img src="./logo.png" alt="Emeralda Emporium" />
        <div>
          <div className="brand-name">Emeralda</div>
          <div className="brand-sub">Emporium Tracker</div>
        </div>
      </div>

      <button className="summary no-drag" onClick={() => { sound.play('select'); session.go('portfolio') }}>
        <div className="eyebrow">Collection value</div>
        <div style={{ margin: '4px 0' }}><RollingMoney value={totals.marketValue} size={22} /></div>
        {change !== undefined ? (
          <div className={`num tiny ${tone(change)}`} style={{ fontWeight: 600 }}>
            {change >= 0 ? '▲' : '▼'} {Money.signed(change)} {ratio !== undefined && `(${Money.percent(ratio)})`} <span className="faint">since last update</span>
          </div>
        ) : (
          <div className="tiny faint">{totals.units} cards</div>
        )}
      </button>

      <nav className="nav">
        {SECTIONS.map((section, index) => {
          const Icon = ICONS[section.id]
          const on = session.section === section.id
          return (
            <button key={section.id} className={`nav-item no-drag ${on ? 'on' : ''}`} onClick={() => { if (!on) { sound.play('select'); session.go(section.id) } }}>
              <Icon size={15} />
              <span>{section.title}</span>
              {section.id === 'inventory' && units > 0 && <span className="badge" style={{ marginLeft: 'auto' }}>{units}</span>}
              {section.id === 'shows' && show && <span className="live-dot" style={{ marginLeft: 'auto' }} />}
              <span className="key" style={section.id === 'inventory' && units > 0 || section.id === 'shows' && show ? { marginLeft: 6 } : undefined}>Ctrl {index + 1}</span>
            </button>
          )
        })}
      </nav>

      <div style={{ flex: 1 }} />

      {ready && (
        <button className="update-pill no-drag" onClick={() => { sound.play('press'); updates.install() }} title={updates.status.notes || 'Restart into the new version'}>
          <ArrowDownCircle size={16} />
          <div>
            <div style={{ fontWeight: 800, fontSize: 12 }}>Update ready</div>
            <div style={{ fontSize: 10.5, opacity: 0.8, fontWeight: 600 }}>Build {updates.status.build} · click to restart</div>
          </div>
        </button>
      )}
      {updates.status.state === 'installing' && <div className="row tiny muted" style={{ padding: '0 10px' }}><RefreshCw size={12} className="spin" /> Installing update…</div>}

      {show && (
        <div className="live-pill">
          <span className="live-dot" />
          <span style={{ font: '800 10px var(--display)', color: 'var(--down)' }}>LIVE</span>
          <span className="ellipsis" style={{ fontWeight: 600, fontSize: 12 }}>{show.name}</span>
        </div>
      )}

      <div className="col" style={{ gap: 2 }}>
        <button className="action-row no-drag" style={{ color: show ? 'var(--premium)' : undefined }} onClick={() => {
          sound.play('tap')
          const ended = library.endShow()
          if (ended) {
            const review = ShowMath.combined(library.sales.filter((s) => s.showID === ended.id))
            session.update((s) => { s.selectedShowID = ended.id; s.section = 'shows' })
            session.showBanner(`Ended ${ended.name}. Sold ${Money.usd(review.revenue)}, made ${Money.signed(review.profit)}.`, false, 'success')
          } else {
            session.update((s) => { s.section = 'shows'; s.startShowSheet = true })
          }
        }}>
          {show ? <Square size={13} /> : <Play size={13} />}
          <span className="ellipsis">{show ? `End ${show.name}` : 'Start show session'}</span>
        </button>
        <button className="action-row no-drag" onClick={() => { sound.play('whoosh'); session.openBundle() }}>
          <Layers size={13} /> {session.bundleOpen ? 'Bundle open' : 'Add bundle'}
        </button>
        <button className="action-row no-drag" disabled={session.isRefreshing || !library.lots.length} onClick={() => session.refreshAll()}>
          <RefreshCw size={13} className={session.isRefreshing ? 'spin' : ''} />
          <span className="ellipsis">{session.isRefreshing ? session.refreshLabel ?? 'Refreshing…' : 'Refresh prices'}</span>
        </button>
      </div>

      <div className="row" style={{ paddingTop: 4 }}>
        <button className="icon-btn no-drag" title={settings.soundOn ? 'Turn sounds off (Ctrl+Shift+M)' : 'Turn sounds on (Ctrl+Shift+M)'} onClick={() => settings.set('soundOn', !settings.soundOn)} style={{ color: settings.soundOn ? 'var(--gold)' : 'var(--faint)' }}>
          {settings.soundOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
        </button>
        <select className="select no-drag" style={{ width: 80 }} value={settings.currency} title={settings.currencyWarning ?? 'Show amounts in another currency'} onChange={(e) => { settings.set('currency', e.target.value); sound.play('toggle') }}>
          {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
        </select>
        <div style={{ flex: 1 }} />
        <button className="icon-btn no-drag" title="Settings (Ctrl+,)" onClick={() => { sound.play('tap'); session.set('settingsOpen', true) }}><Gear size={14} /></button>
      </div>
    </aside>
  )
}
