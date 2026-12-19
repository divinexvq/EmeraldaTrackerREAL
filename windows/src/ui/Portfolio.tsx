import { useEffect, useMemo, useState } from 'react'
import { ArrowDownRight, ArrowUpRight, Banknote, BadgeCheck, CircleDollarSign, Layers, LineChart, RefreshCw, ShoppingCart, LayoutGrid } from 'lucide-react'
import { CURVE_MODES, CurveMode, historyRangeFor, moverChange, moverRatio, Mover, portfolioCurve, portfolioMovers, priceHistory, traceable } from '../engine/history'
import { library } from '../engine/library'
import { ChartDay, PortfolioMath, unrealizedRatio } from '../engine/math'
import { CHART_RANGES, ChartRange, rangeInfo, saleProfit, saleRevenue } from '../engine/models'
import { session } from '../engine/session'
import { Money, settings, tone } from '../engine/settings'
import { sound } from '../engine/sound'
import { plural, shortDate, time } from '../engine/util'
import { PortfolioChart } from './charts'
import { CardThumb, ChangeBadge, EmptyState, Eyebrow, GainText, MetricTile, RollingMoney, Skeleton, SlidingPills, Spinner, useStores } from './common'

export function Portfolio() {
  useStores(library, session, settings, priceHistory)
  const quote = session.price
  const totals = PortfolioMath.totals(library.lots, library.sales, quote)
  const range = session.chartRange
  const mode = settings.curveMode as CurveMode
  const historyRange = historyRangeFor(range)
  const [loading, setLoading] = useState(false)
  const [hover, setHover] = useState<ChartDay | null>(null)

  const lotKey = library.lots.map((l) => `${l.id.slice(0, 8)}${l.quantity}${l.averageCost}${l.acquiredAt}${l.condition ?? ''}${l.grade ?? ''}${l.priceOverride ?? -1}`).join('')
  useEffect(() => {
    const ids = [...new Set(library.lots.filter(traceable).map((l) => l.cardID))]
    const missing = ids.filter((id) => {
      const hit = priceHistory.cached(id, historyRange)
      return !hit || Date.now() - hit.fetchedAt > (historyRange === 'month' ? 4 : 10) * 3600_000
    })
    if (!missing.length) return
    let cancelled = false
    setLoading(true)
    priceHistory.loadMany(missing, historyRange).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [historyRange, lotKey])

  const curve = useMemo(() => portfolioCurve({
    lots: library.lots,
    range,
    mode,
    history: (id) => priceHistory.cached(id, historyRange),
    unitValueNow: (lot) => PortfolioMath.unitValue(lot, quote(lot)),
    snapshots: library.snapshots
  }), [library.version, priceHistory.version, range, mode, session.version])
  const movers = useMemo(() => portfolioMovers(library.lots, range, (id) => priceHistory.cached(id, historyRange), (lot) => PortfolioMath.unitMarket(lot, quote(lot))), [library.version, priceHistory.version, range, session.version])
  const points = curve ?? PortfolioMath.dailySeries(library.snapshots, range)
  const holdings = PortfolioMath.sorted(library.lots, 'value', quote).slice(0, 8)
  const recent = [...library.sales].sort((a, b) => time(b.soldAt) - time(a.soldAt)).slice(0, 6)
  const collections = PortfolioMath.breakdown(library.collections, library.lots, quote)
  const ids = new Set(library.lots.filter(traceable).map((l) => l.cardID))
  const done = [...ids].filter((id) => priceHistory.cached(id, historyRange)).length
  const hour = new Date().getHours()
  const greeting = `${hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}. Here’s how your cards are doing.`

  const first = points[0]
  const shown = hover?.marketValue ?? totals.marketValue
  const base = first?.marketValue ?? 0
  const delta = shown - base
  const ratio = base > 0.009 ? delta / base : undefined

  return (
    <div className="screen">
      <div className="screen-pad">
        <div className="row base spread">
          <div>
            <h1 className="h1">Portfolio</h1>
            <div className="sub">{greeting}</div>
          </div>
          <button className="btn no-drag" disabled={session.isRefreshing || !library.lots.length} onClick={() => session.refreshAll()}>
            <RefreshCw size={14} className={session.isRefreshing ? 'spin' : ''} /> {session.isRefreshing ? session.refreshLabel ?? 'Refreshing…' : 'Refresh prices'}
          </button>
        </div>

        {!library.lots.length && !library.sales.length ? (
          <EmptyState
            icon={<Layers size={28} />}
            title="Start your collection"
            message="Search any card, add what you own, and this page tracks its value every day with TCGplayer price history — gains, losses, and your biggest movers."
            button="Search cards"
            onClick={() => session.go('research')}
          />
        ) : (
          <>
            <div className="card big appear">
              <div className="row top spread wrap" style={{ gap: 16 }}>
                <div className="col" style={{ gap: 8 }}>
                  <Eyebrow>{hover ? shortDate(hover.date) : 'Collection value'}</Eyebrow>
                  <div style={{ textShadow: '0 0 30px rgba(107,237,163,0.18)' }}><RollingMoney value={shown} size={48} /></div>
                  <div className="row">
                    {points.length >= 2 ? (
                      <>
                        <ChangeBadge amount={delta} ratio={ratio} />
                        <span className="small faint">{hover ? `since ${shortDate(first?.date)}` : rangeInfo(range).long}</span>
                      </>
                    ) : <span className="small faint">Your line appears once prices load.</span>}
                  </div>
                </div>
                <div className="col" style={{ alignItems: 'flex-end', gap: 10 }}>
                  <SlidingPills items={CHART_RANGES} value={range} onChange={(r) => session.set('chartRange', r as ChartRange)} />
                  <SlidingPills items={CURVE_MODES} value={mode} onChange={(m) => settings.set('curveMode', m)} />
                </div>
              </div>
              <div style={{ marginTop: 14 }}>
                {points.length >= 2 ? <PortfolioChart points={points} range={range} hover={hover} onHover={setHover} /> : <Skeleton height={250} radius={14} />}
              </div>
              <div className="row small" style={{ gap: 14, marginTop: 10 }}>
                <span className="row" style={{ gap: 6 }}><span style={{ width: 7, height: 7, borderRadius: 4, background: 'var(--gold)' }} /><span className="muted">Value</span></span>
                <span className="row" style={{ gap: 6 }}><span style={{ width: 12, height: 2, background: 'rgba(255,255,255,0.45)' }} /><span className="muted">Cost</span></span>
                <div style={{ flex: 1 }} />
                {loading && ids.size > 0 ? (
                  <span className="row faint"><Spinner size={12} /> Loading price history {done} of {ids.size}</span>
                ) : curve ? (
                  <span className="row gold"><BadgeCheck size={13} /> TCGplayer price history</span>
                ) : totals.unpricedUnits > 0 ? (
                  <span className="faint">{totals.unpricedUnits} {plural(totals.unpricedUnits, 'card has', 'cards have')} no market price and count at cost.</span>
                ) : null}
              </div>
            </div>

            <div className="metric-grid appear" style={{ animationDelay: '60ms' }}>
              <MetricTile label="On hand" value={`${totals.units}`} detail={`${totals.lots} ${plural(totals.lots, 'lot', 'lots')}`} icon={<Layers size={15} />} />
              <MetricTile label="Cost basis" value={Money.usd(totals.costBasis)} detail="What the cards on hand cost" icon={<CircleDollarSign size={15} />} />
              <MetricTile label="Unrealized" value={Money.signed(totals.unrealized)} detail={unrealizedRatio(totals) !== undefined ? Money.percent(unrealizedRatio(totals)!) : 'No priced cards yet'} valueTone={tone(totals.unrealized)} detailTone={tone(totals.unrealized)} icon={<LineChart size={15} />} />
              <MetricTile label="Total sold" value={Money.usd(totals.revenue)} detail={`${totals.soldUnits} ${plural(totals.soldUnits, 'card', 'cards')}`} icon={<ShoppingCart size={15} />} />
              <MetricTile label="Realized profit" value={Money.signed(totals.realized)} detail="Sale price minus what you paid" valueTone={tone(totals.realized)} detailTone={tone(totals.realized)} icon={<Banknote size={15} />} />
            </div>

            {movers.length > 0 && (
              <div className="row top appear" style={{ gap: 16, animationDelay: '120ms' }}>
                <MoverColumn title="Biggest gains" up rows={movers.filter((m) => moverChange(m) > 0.004).sort((a, b) => moverChange(b) - moverChange(a)).slice(0, 5)} empty={`Nothing went up over the ${rangeInfo(range).long}.`} range={range} />
                <MoverColumn title="Biggest drops" rows={movers.filter((m) => moverChange(m) < -0.004).sort((a, b) => moverChange(a) - moverChange(b)).slice(0, 5)} empty={`Nothing went down over the ${rangeInfo(range).long}.`} range={range} />
              </div>
            )}

            {holdings.length > 0 && (
              <div className="card big appear" style={{ animationDelay: '180ms' }}>
                <div className="row spread" style={{ marginBottom: 12 }}>
                  <Eyebrow>Top holdings</Eyebrow>
                  <button className="link gold no-drag" onClick={() => session.go('inventory')}>See all</button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))', gap: 14 }}>
                  {holdings.map((lot, index) => {
                    const q = quote(lot)
                    return (
                      <button key={lot.id} className="tile no-drag appear" style={{ animationDelay: `${index * 30}ms`, alignItems: 'center' }} onClick={() => { sound.play('select'); session.update((s) => { s.selectedLotID = lot.id; s.section = 'inventory' }) }}>
                        <CardThumb src={lot.imageLarge || lot.imageSmall} width={110} grade={lot.grade} />
                        <div style={{ width: '100%' }}>
                          <div className="name ellipsis">{lot.name}</div>
                          <div className="row spread">
                            <span className="num" style={{ fontWeight: 700 }}>{Money.usd(PortfolioMath.value(lot, q))}</span>
                            <GainText amount={PortfolioMath.gainAmount(lot, q)} />
                          </div>
                          <div className="tiny faint ellipsis">{lot.setName}{lot.quantity > 1 ? ` · ×${lot.quantity}` : ''}</div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="row top appear" style={{ gap: 16, animationDelay: '240ms' }}>
              <div className="card big grow col" style={{ gap: 12 }}>
                <Eyebrow>Collections</Eyebrow>
                {collections.map((row) => (
                  <button key={row.id} className="plain-button hover-row no-drag" style={{ padding: 6 }} onClick={() => { sound.play('select'); session.update((s) => { s.collectionFilter = row.id; s.section = 'inventory' }) }}>
                    <div className="row" style={{ marginBottom: 6 }}>
                      <span className="grow ellipsis" style={{ fontWeight: 600 }}>{row.name}</span>
                      <span className="small faint">{row.units} cards</span>
                      <span className="num" style={{ fontWeight: 600 }}>{Money.usd(row.value)}</span>
                    </div>
                    <div className="share-bar"><div style={{ width: `${totals.marketValue > 0 ? (row.value / totals.marketValue) * 100 : 0}%` }} /></div>
                  </button>
                ))}
              </div>
              <div className="card big grow col" style={{ gap: 12 }}>
                <Eyebrow>Latest sales</Eyebrow>
                {!recent.length ? <div className="small faint">No sales yet.</div> : recent.map((sale) => (
                  <button key={sale.id} className="plain-button hover-row row no-drag" style={{ padding: 6 }} onClick={() => { sound.play('select'); session.update((s) => { s.selectedSaleID = sale.id; s.section = 'sold' }) }}>
                    <CardThumb src={sale.imageSmall} width={30} grade={sale.grade} />
                    <div className="grow">
                      <div className="ellipsis" style={{ fontWeight: 600 }}>{sale.name}</div>
                      <div className="tiny faint">{shortDate(sale.soldAt)}</div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div className="num" style={{ fontWeight: 600 }}>{Money.usd(saleRevenue(sale))}</div>
                      <div className={`num tiny ${tone(saleProfit(sale))}`}>{Money.signed(saleProfit(sale))}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="tiny faint" style={{ lineHeight: 1.5 }}>
              Values use TCGplayer market prices. The line is rebuilt from TCGplayer’s price history for each card you hold, so it has a real shape from day one. Graded cards and cards with your own price stay at the price you set.
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function MoverColumn({ title, up = false, rows, empty, range }: { title: string; up?: boolean; rows: Mover[]; empty: string; range: ChartRange }) {
  const Icon = up ? ArrowUpRight : ArrowDownRight
  const color = up ? 'var(--up)' : 'var(--down)'
  return (
    <div className="card big grow col" style={{ gap: 10 }}>
      <div className="row">
        <Icon size={15} color={color} />
        <Eyebrow>{title}</Eyebrow>
        <div style={{ flex: 1 }} />
        <span className="tiny faint">{rangeInfo(range).title}</span>
      </div>
      {!rows.length ? <div className="small faint">{empty}</div> : rows.map((m, index) => (
        <button key={m.lot.id} className="plain-button hover-row row no-drag appear" style={{ padding: 6, animationDelay: `${index * 40}ms` }} onClick={() => { sound.play('select'); session.update((s) => { s.selectedLotID = m.lot.id; s.section = 'inventory' }) }}>
          <CardThumb src={m.lot.imageSmall} width={30} grade={m.lot.grade} />
          <div className="grow">
            <div className="ellipsis" style={{ fontWeight: 600 }}>{m.lot.name}</div>
            <div className="tiny faint num">{Money.usd(m.startPrice)} → {Money.usd(m.nowPrice)}{m.lot.quantity > 1 ? ` · ×${m.lot.quantity}` : ''}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="num" style={{ fontWeight: 600, color }}>{Money.signed(moverChange(m))}</div>
            {moverRatio(m) !== undefined && <span className="num tiny" style={{ color, background: up ? 'rgba(79,227,143,0.13)' : 'rgba(255,107,107,0.13)', padding: '1px 6px', borderRadius: 99, fontWeight: 600 }}>{Money.percent(moverRatio(m)!)}</span>}
          </div>
        </button>
      ))}
    </div>
  )
}

export { LayoutGrid }
