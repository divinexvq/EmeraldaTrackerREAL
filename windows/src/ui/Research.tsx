import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, ArrowUpDown, BadgeCheck, ChevronRight, Clock, Flame, LayoutGrid, Layers, Lightbulb, List, Search, Sparkle, SquareStack, WifiOff, X } from 'lucide-react'
import { CatalogSet, coreName, pokemonNames, setCatalog } from '../engine/catalog'
import { library } from '../engine/library'
import { bestPrice, cardNumberLabel, isJapanese, priceMap, RemoteCard, VariantName } from '../engine/models'
import { session, SearchSuggestion } from '../engine/session'
import { Money, settings } from '../engine/settings'
import { sound } from '../engine/sound'
import { KINDS, LANGUAGES, SORTS } from '../engine/tcgplayer'
import { Menu, RemoteImage, Skeleton, SlidingPills, Spinner, Tag, useStores } from './common'

const TRENDING = ['Charizard', 'Umbreon', 'Pikachu', 'Mewtwo', 'Lugia', 'Gengar', 'Rayquaza', 'Eevee']
const SUGGESTION_ICONS = { pokemon: Sparkle, set: SquareStack, owned: BadgeCheck, recent: Clock }

export function Research() {
  useStores(session, library, settings)
  const input = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const [highlighted, setHighlighted] = useState<number>()
  const [popular, setPopular] = useState<CatalogSet[]>([])

  useEffect(() => {
    session.ownedNames = [...new Set(library.lots.map((l) => l.name))].sort()
    pokemonNames.load()
    if (!session.query) input.current?.focus()
    setCatalog.all().then((all) => {
      const english = all.filter((s) => !s.japanese && s.abbreviation && s.abbreviation !== 'PR')
      setPopular(english.sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '')).slice(0, 10))
    })
  }, [])
  useEffect(() => { input.current?.focus() }, [session.focusSearchToken])
  useEffect(() => {
    if (session.results.length) session.rememberInventoryQuotes(new Set(session.results.map((c) => c.id)))
  }, [session.results.map((c) => c.id).join('|')])

  const showSuggestions = focused && session.suggestions.length > 0 && session.query.trim().length > 0
  const hasQuery = session.query.trim().length >= 2 || !!session.searchOptions.setName
  const mode = session.tradeOpen ? 'trade' : session.bundleOpen ? 'bundle' : 'collect'

  const pick = (s: SearchSuggestion) => {
    sound.play('select')
    setHighlighted(undefined)
    if (s.kind === 'set') {
      session.query = ''
      session.browseSet(s.title)
    } else session.search(s.title)
  }

  const subtitle = session.tradeOpen
    ? 'Pick the cards you are taking. Switch to Inventory and choose Give this for the cards you are giving.'
    : session.bundleOpen
      ? 'Add each card to the bundle. Its cost is its share of the bundle’s TCGplayer market value, multiplied by what you paid.'
      : 'Every English and Japanese card and sealed product on TCGplayer, with live market prices.'

  const owned = (card: RemoteCard) => library.lots.filter((l) => l.cardID === card.id).reduce((s, l) => s + l.quantity, 0)
  const loadMoreIfNeeded = (index: number) => { if (index >= session.results.length - 8) session.loadMore() }

  return (
    <div className="screen" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div className="col" style={{ padding: '44px 28px 14px', gap: 14, position: 'relative', zIndex: 10 }}>
        <div className="row top spread">
          <div>
            <h1 className="h1">Search</h1>
            <div className="sub">{subtitle}</div>
          </div>
          {!session.bundleOpen && !session.tradeOpen && (
            <div className="row">
              <button className="btn no-drag" onClick={() => { sound.play('whoosh'); session.openTrade() }}><ArrowLeftRight size={14} /> Take trade</button>
              <button className="btn no-drag" onClick={() => { sound.play('whoosh'); session.openBundle() }}><Layers size={14} /> Add bundle</button>
            </div>
          )}
        </div>
        <div style={{ position: 'relative' }}>
          <div className="field big no-drag">
            <Search size={17} className="faint" />
            <input
              ref={input}
              placeholder="Search cards, sets, numbers — try “charizard 4/102”, “evs umbreon”, “151 sir”"
              value={session.query}
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 150)}
              onChange={(e) => { setHighlighted(undefined); session.queryChanged(e.target.value) }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' && showSuggestions) { e.preventDefault(); setHighlighted(Math.min(session.suggestions.length - 1, (highlighted ?? -1) + 1)); sound.play('tap') }
                else if (e.key === 'ArrowUp' && showSuggestions && highlighted !== undefined) { e.preventDefault(); setHighlighted(highlighted <= 0 ? undefined : highlighted - 1); sound.play('tap') }
                else if (e.key === 'Escape' && showSuggestions) { session.set('suggestions', []) }
                else if (e.key === 'Enter') {
                  if (showSuggestions && highlighted !== undefined && session.suggestions[highlighted]) pick(session.suggestions[highlighted])
                  else session.submitSearch()
                }
              }}
            />
            {session.isSearching && <Spinner />}
            {session.query && <button className="link" onClick={() => { session.queryChanged(''); input.current?.focus() }}><X size={15} /></button>}
            <span className="tiny faint">Ctrl F</span>
            {session.isSearching && <div className="progress-bar" />}
          </div>
          {showSuggestions && (
            <div className="suggestions">
              {session.suggestions.map((s, i) => {
                const Icon = SUGGESTION_ICONS[s.kind]
                return (
                  <button key={s.kind + s.title} className={`suggestion ${highlighted === i ? 'on' : ''}`} onMouseDown={(e) => { e.preventDefault(); pick(s) }}>
                    <Icon size={14} className="gold" />
                    <span className="grow ellipsis" style={{ fontWeight: 500 }}>{s.title}</span>
                    <span className="tiny faint">{s.detail}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          <SlidingPills items={KINDS} value={session.searchOptions.kind} onChange={(kind) => session.setSearchOptions((o) => ({ ...o, kind }))} />
          <SlidingPills items={LANGUAGES} value={session.searchOptions.language} onChange={(language) => session.setSearchOptions((o) => ({ ...o, language }))} />
          <select className="select no-drag" value={session.searchOptions.sort} onChange={(e) => { sound.play('select'); session.setSearchOptions((o) => ({ ...o, sort: e.target.value as any })) }}>
            {SORTS.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
          {session.searchOptions.setName && (
            <button className="chip on no-drag" onClick={() => { sound.play('tap'); session.setSearchOptions((o) => ({ ...o, setName: undefined })) }}>
              <SquareStack size={12} /> <span className="ellipsis" style={{ maxWidth: 260 }}>{session.searchOptions.setName}</span> <X size={12} />
            </button>
          )}
          <div style={{ flex: 1 }} />
          <div className="pills">
            <button className={`pill ${settings.searchGrid ? 'on' : ''}`} style={settings.searchGrid ? { background: 'var(--accent)' } : undefined} onClick={() => { sound.play('toggle'); settings.set('searchGrid', true) }}><LayoutGrid size={13} /></button>
            <button className={`pill ${!settings.searchGrid ? 'on' : ''}`} style={!settings.searchGrid ? { background: 'var(--accent)' } : undefined} onClick={() => { sound.play('toggle'); settings.set('searchGrid', false) }}><List size={13} /></button>
          </div>
        </div>
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: '0 28px 28px' }} onScroll={(e) => {
        const el = e.currentTarget
        if (el.scrollTop + el.clientHeight > el.scrollHeight - 600) session.loadMore()
      }}>
        {!hasQuery ? (
          <Discover popular={popular} />
        ) : session.searchError ? (
          <Message icon={<WifiOff size={26} />} title="Search didn’t go through" message={session.searchError} tone="var(--down)" />
        ) : !session.results.length && session.isSearching ? (
          <div className="result-grid">{Array.from({ length: 12 }, (_, i) => <div key={i} className="col"><Skeleton height={210} radius={10} /><Skeleton width={120} height={12} /><Skeleton width={80} height={10} /></div>)}</div>
        ) : session.hasSearched && !session.results.length ? (
          <Message icon={<Search size={26} />} title="No cards matched" message="Try fewer words, a set code like EVS or OBF, or just the card number such as 4/102." tone="var(--muted)" />
        ) : (
          <div className="col" style={{ gap: 12 }}>
            <div className="row wrap">
              <span className="small muted">{session.totalCount > session.results.length ? `${session.results.length} of ${session.totalCount.toLocaleString()} results` : `${session.results.length} ${session.results.length === 1 ? 'result' : 'results'}`}</span>
              {session.searchSummary && <Tag color="gold">{session.searchSummary}</Tag>}
              {session.searchCorrection && (
                <span className="row small">
                  <span className="faint">Showing results for</span><span style={{ fontWeight: 600 }}>{session.searchCorrection}</span>
                  <button className="link gold" onClick={() => session.search(session.searchCorrection!)}>Use it</button>
                </span>
              )}
            </div>
            {session.searchFacets.sets.length > 1 && !session.searchOptions.setName && (
              <div className="row" style={{ overflowX: 'auto', paddingBottom: 4 }}>
                {session.searchFacets.sets.slice(0, 14).map((f) => (
                  <button key={f.value} className="chip no-drag" style={{ flex: 'none' }} onClick={() => { sound.play('select'); session.browseSet(f.value) }}>
                    {f.value} <span className="faint">{f.count}</span>
                  </button>
                ))}
              </div>
            )}
            {settings.searchGrid ? (
              <div className="result-grid">
                {session.results.map((card, index) => <ResultTile key={card.id} card={card} index={index} owned={owned(card)} mode={mode} onShow={() => loadMoreIfNeeded(index)} />)}
              </div>
            ) : (
              <div className="col" style={{ gap: 4 }}>
                {session.results.map((card, index) => <ResultRow key={card.id} card={card} owned={owned(card)} mode={mode} onShow={() => loadMoreIfNeeded(index)} />)}
              </div>
            )}
            {session.isLoadingMore && <div className="row small faint" style={{ justifyContent: 'center', padding: 10 }}><Spinner size={12} /> Loading more</div>}
          </div>
        )}
      </div>
    </div>
  )
}

function useVisible(onShow: () => void) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && onShow())
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  return ref
}

function tap(card: RemoteCard, mode: string) {
  sound.play('select')
  if (mode === 'trade') session.addToTrade(card)
  else session.selectCard(session.selectedCardID === card.id ? undefined : card)
}

function ResultTile({ card, owned, mode, index, onShow }: { card: RemoteCard; owned: number; mode: string; index: number; onShow: () => void }) {
  const ref = useVisible(onShow)
  const prices = priceMap(card)
  const variant = VariantName.preferred(prices, card.rarity)
  const price = variant ? bestPrice(prices[variant]) : undefined
  const selected = session.selectedCardID === card.id
  const taking = session.tradeLines.some((l) => l.card.id === card.id)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  return (
    <>
      <button
        ref={ref}
        className={`tile no-drag appear ${selected || taking ? 'on' : ''}`}
        style={{ animationDelay: `${Math.min(index, 18) * 18}ms` }}
        onClick={() => tap(card, mode)}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }) }}
      >
        <div className="art">
          <RemoteImage src={card.images?.large ?? card.images?.small} />
          {owned > 0 && <span className="count-badge">{owned}</span>}
        </div>
        <div className="col" style={{ gap: 3 }}>
          <div className="name clamp2">{card.name}</div>
          <div className="tiny faint ellipsis">{card.set.name} · {cardNumberLabel(card)}</div>
          <div className="row" style={{ gap: 6 }}>
            <span className="price">{price !== undefined ? Money.usd(price) : <span className="faint" style={{ fontSize: 12, fontWeight: 500 }}>No price</span>}</span>
            <div style={{ flex: 1 }} />
            {isJapanese(card) && <Tag color="premium">JP</Tag>}
            {card.rarity && card.rarity.length <= 14 && <Tag>{card.rarity}</Tag>}
          </div>
        </div>
        {mode !== 'collect' && (
          <div className="row" onClick={(e) => e.stopPropagation()}>
            {mode === 'trade' ? (
              <span className="small gold" style={{ fontWeight: 600 }}>{taking ? 'Taking' : 'Take this'}</span>
            ) : (
              <button className="btn small gold" onClick={() => { sound.play('coin'); session.addToBundle(card) }}>Add to bundle</button>
            )}
          </div>
        )}
      </button>
      {menu && <ContextMenu card={card} at={menu} onClose={() => setMenu(null)} />}
    </>
  )
}

function ResultRow({ card, owned, mode, onShow }: { card: RemoteCard; owned: number; mode: string; onShow: () => void }) {
  const ref = useVisible(onShow)
  const prices = priceMap(card)
  const variant = VariantName.preferred(prices, card.rarity)
  const price = variant ? bestPrice(prices[variant]) : undefined
  const on = session.selectedCardID === card.id || session.tradeLines.some((l) => l.card.id === card.id)
  return (
    <button ref={ref} className={`result-row no-drag ${on ? 'on' : ''}`} onClick={() => tap(card, mode)}>
      <div className="thumb" style={{ width: 40, height: 56 }}><RemoteImage src={card.images?.small} /></div>
      <div className="grow">
        <div className="ellipsis" style={{ fontWeight: 600 }}>{card.name}</div>
        <div className="tiny faint ellipsis">{card.set.name} · {cardNumberLabel(card)}{card.rarity ? ` · ${card.rarity}` : ''}</div>
      </div>
      {isJapanese(card) && <Tag color="premium">JP</Tag>}
      {owned > 0 && <Tag color="gold">×{owned} owned</Tag>}
      <span className="num gold" style={{ fontWeight: 700, width: 90, textAlign: 'right' }}>{price !== undefined ? Money.usd(price) : '—'}</span>
      {mode === 'bundle' && <span onClick={(e) => e.stopPropagation()}><button className="btn small gold" onClick={() => { sound.play('coin'); session.addToBundle(card) }}>Add</button></span>}
    </button>
  )
}

function ContextMenu({ card, at, onClose }: { card: RemoteCard; at: { x: number; y: number }; onClose: () => void }) {
  useEffect(() => {
    const away = () => onClose()
    setTimeout(() => window.addEventListener('mousedown', away), 0)
    return () => window.removeEventListener('mousedown', away)
  }, [])
  return (
    <div className="menu" style={{ position: 'fixed', left: at.x, top: at.y, right: 'auto' }} onMouseDown={(e) => e.stopPropagation()}>
      <button onClick={() => { onClose(); session.beginAdd(card) }}>Add to collection</button>
      <button onClick={() => { onClose(); session.addToBundle(card) }}>Add to bundle</button>
      <button onClick={() => { onClose(); session.addToTrade(card) }}>Take in trade</button>
      {card.tcgplayer?.url && <><hr /><button onClick={() => { onClose(); window.api?.openExternal(card.tcgplayer!.url!) }}>Open on TCGplayer</button></>}
    </div>
  )
}

function Discover({ popular }: { popular: CatalogSet[] }) {
  useStores(settings)
  return (
    <div className="col" style={{ gap: 22 }}>
      {settings.recentSearches.length > 0 && (
        <div className="col" style={{ gap: 10 }}>
          <div className="row spread"><div className="eyebrow">Recent</div><button className="link" onClick={() => { sound.play('tap'); settings.set('recentSearches', []) }}>Clear</button></div>
          <div className="row wrap">{settings.recentSearches.map((t) => <button key={t} className="chip no-drag" onClick={() => session.search(t)}><Clock size={12} /> {t}</button>)}</div>
        </div>
      )}
      <div className="col" style={{ gap: 10 }}>
        <div className="eyebrow">Trending</div>
        <div className="row wrap">{TRENDING.map((t) => <button key={t} className="chip no-drag" onClick={() => session.search(t)}><Flame size={12} /> {t}</button>)}</div>
      </div>
      {popular.length > 0 && (
        <div className="col" style={{ gap: 10 }}>
          <div className="eyebrow">Newest sets</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 12 }}>
            {popular.map((set, i) => (
              <button key={set.name} className="set-card no-drag appear" style={{ animationDelay: `${i * 30}ms` }} onClick={() => { sound.play('select'); session.browseSet(set.name) }}>
                <span className="set-code">{set.abbreviation}</span>
                <div className="grow">
                  <div className="ellipsis" style={{ fontWeight: 600 }}>{coreName(set.name).trim()}</div>
                  <div className="tiny faint">{set.releaseDate?.slice(0, 4)}</div>
                </div>
                <ChevronRight size={14} className="faint" />
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="card col" style={{ gap: 8 }}>
        <div className="eyebrow">Search tips</div>
        {[
          ['Name, number and set together', 'charizard base set 4/102'],
          ['Set codes work', 'evs umbreon · obf charizard · MEW'],
          ['Rarity words narrow it', '151 sir · moonbreon alt art · ir'],
          ['Language and sealed', 'japanese pikachu · sealed 151'],
          ['Paste a TCGplayer link', 'tcgplayer.com/product/…']
        ].map(([title, example]) => (
          <div key={title} className="row base small"><Lightbulb size={12} className="gold" /><span style={{ fontWeight: 500 }}>{title}</span><span className="faint">{example}</span></div>
        ))}
      </div>
    </div>
  )
}

function Message({ icon, title, message, tone }: { icon: React.ReactNode; title: string; message: string; tone: string }) {
  return (
    <div className="empty">
      <div style={{ color: tone }}>{icon}</div>
      <h3>{title}</h3>
      <p>{message}</p>
    </div>
  )
}

export { ArrowUpDown, Menu }
