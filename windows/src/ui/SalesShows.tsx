import { useState } from 'react'
import { Play, Search, Store } from 'lucide-react'
import { library } from '../engine/library'
import { ShowBucket, ShowMath } from '../engine/math'
import { lotNumberLabel, saleProfit, saleRevenue, VariantName } from '../engine/models'
import { session } from '../engine/session'
import { Money, settings, tone } from '../engine/settings'
import { sound } from '../engine/sound'
import { plural, shortDate, shortDateTime, time } from '../engine/util'
import { CardThumb, EmptyState, Eyebrow, Modal, useStores } from './common'

export function Sales() {
  useStores(library, session, settings)
  const query = session.soldQuery.trim().toLowerCase()
  const rows = [...library.sales]
    .filter((s) => !query || [s.name, s.setName, s.collectionName, s.notes].some((t) => t.toLowerCase().includes(query)))
    .sort((a, b) => time(b.soldAt) - time(a.soldAt))
  const revenue = rows.reduce((s, x) => s + saleRevenue(x), 0)
  const profit = rows.reduce((s, x) => s + saleProfit(x), 0)
  return (
    <div className="screen" style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="col" style={{ padding: '44px 28px 12px', gap: 14 }}>
        <div className="row base spread">
          <div>
            <h1 className="h1">Sold</h1>
            <div className="sub">Every sale stays here after the card leaves inventory.</div>
          </div>
          <div className="row">
            <div className="card" style={{ padding: '8px 14px' }}><div className="eyebrow">Proceeds</div><div className="num" style={{ fontWeight: 700, fontSize: 17 }}>{Money.usd(revenue)}</div></div>
            <div className="card" style={{ padding: '8px 14px' }}><div className="eyebrow">Profit</div><div className={`num ${tone(profit)}`} style={{ fontWeight: 700, fontSize: 17 }}>{Money.signed(profit)}</div></div>
          </div>
        </div>
        <div className="field"><Search size={14} className="faint" /><input placeholder="Filter sales" value={session.soldQuery} onChange={(e) => session.set('soldQuery', e.target.value)} /></div>
      </div>
      {!library.sales.length ? (
        <EmptyState title="No sales yet" message="When you mark a card sold, it moves here with what you paid, what you sold it for, and the profit." />
      ) : !rows.length ? (
        <div className="small faint" style={{ padding: '20px 28px' }}>No sales match this filter.</div>
      ) : (
        <>
          <div className="list-head">
            <span className="grow">Sale</span>
            <span style={{ width: 44, textAlign: 'right' }}>Qty</span>
            <span style={{ width: 88, textAlign: 'right' }}>Each</span>
            <span style={{ width: 100, textAlign: 'right' }}>Proceeds</span>
            <span style={{ width: 100, textAlign: 'right' }}>Profit</span>
          </div>
          <div style={{ paddingBottom: 20 }}>
            {rows.map((sale) => (
              <div key={sale.id} className={`lot-row ${session.selectedSaleID === sale.id ? 'on' : ''}`} onClick={() => { sound.play('select'); session.set('selectedSaleID', session.selectedSaleID === sale.id ? undefined : sale.id) }}>
                <div className="row grow" style={{ gap: 10 }}>
                  <CardThumb src={sale.imageSmall} width={32} grade={sale.grade} />
                  <div className="grow">
                    <div className="ellipsis" style={{ fontWeight: 600 }}>{sale.name}</div>
                    <div className="tiny faint ellipsis">{shortDate(sale.soldAt)} · {sale.setName} · {lotNumberLabel(sale)} · {VariantName.display(sale.variant)}{sale.notes ? ` · ${sale.notes}` : ''}</div>
                  </div>
                </div>
                <span className="r" style={{ width: 44 }}>{sale.quantity}</span>
                <span className="r muted" style={{ width: 88 }}>{Money.usd(sale.unitPrice)}</span>
                <span className="r" style={{ width: 100, fontWeight: 600 }}>{Money.usd(saleRevenue(sale))}</span>
                <span className={`r ${tone(saleProfit(sale))}`} style={{ width: 100, fontWeight: 600 }}>{Money.signed(saleProfit(sale))}</span>
              </div>
            ))}
          </div>
          <div className="small faint" style={{ padding: '0 32px 24px' }}>Showing {Money.usd(revenue)} from {rows.length} {plural(rows.length, 'sale', 'sales')}</div>
        </>
      )}
    </div>
  )
}

export function Shows() {
  useStores(library, session, settings)
  const shows = library.shows
  const selected = shows.find((s) => s.id === session.selectedShowID) ?? library.activeShow ?? shows[0]
  return (
    <div className="screen">
      <div className="screen-pad">
        <div className="row base spread">
          <div>
            <h1 className="h1">Shows</h1>
            <div className="sub">Run a session at a card show. Every buy, sale and trade until you end it lands in one log.</div>
          </div>
          {!library.activeShow && <button className="btn gold no-drag" onClick={() => { sound.play('press'); session.set('startShowSheet', true) }}><Play size={14} /> Start session</button>}
        </div>
        {!shows.length ? (
          <EmptyState icon={<Store size={28} />} title="No shows yet" message="Start a session when you set up at a show. Sales and buys you record until you end it are kept together, with totals by collection." button="Start session" onClick={() => session.set('startShowSheet', true)} />
        ) : (
          <div className="row top" style={{ gap: 16 }}>
            <div className="card col" style={{ width: 280, flex: 'none', gap: 6 }}>
              <Eyebrow>Show log</Eyebrow>
              {shows.map((show) => {
                const review = ShowMath.combined(library.sales.filter((s) => s.showID === show.id))
                const on = selected?.id === show.id
                return (
                  <button key={show.id} className={`photo-row no-drag ${on ? 'on' : ''}`} style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }} onClick={() => { sound.play('select'); session.set('selectedShowID', show.id) }}>
                    <div className="row" style={{ width: '100%' }}>
                      <span className="grow ellipsis" style={{ fontWeight: 600 }}>{show.name}</span>
                      {!show.endedAt && <span className="tag" style={{ background: 'rgba(255,107,107,0.15)', color: 'var(--down)' }}>Live</span>}
                    </div>
                    <span className="tiny faint">{shortDate(show.startedAt)}</span>
                    <span className="tiny num muted">{Money.usd(review.revenue)} sold · <span className={tone(review.profit)}>{Money.signed(review.profit)}</span></span>
                  </button>
                )
              })}
            </div>
            {selected && <ShowDetail showID={selected.id} />}
          </div>
        )}
      </div>
    </div>
  )
}

function ShowDetail({ showID }: { showID: string }) {
  useStores(library, settings)
  const show = library.shows.find((s) => s.id === showID)!
  const sales = library.sales.filter((s) => s.showID === showID)
  const events = library.events.filter((e) => e.showID === showID)
  const combined = ShowMath.combined(sales)
  const buckets = ShowMath.byCollection(sales)
  const lines = [
    ...sales.map((s) => ({ id: s.id, date: s.soldAt, title: `${s.notes === 'Trade' ? 'Traded' : 'Sold'} ${s.quantity} × ${s.name}`, detail: s.collectionName, amount: saleRevenue(s), kind: s.notes === 'Trade' ? 'trade-away' : 'sale' })),
    ...events.map((e) => ({ id: e.id, date: e.date, title: e.title, detail: [e.collectionName, e.detail].filter(Boolean).join(' · '), amount: e.amount, kind: e.kind }))
  ].sort((a, b) => time(b.date) - time(a.date))
  return (
    <div className="col grow" style={{ gap: 16 }}>
      <div className="card big col" style={{ gap: 12 }}>
        <div className="row spread">
          <div>
            <div style={{ font: '700 22px var(--display)' }}>{show.name}</div>
            <div className="small faint">{shortDateTime(show.startedAt)}{show.endedAt ? ` — ${shortDateTime(show.endedAt)}` : ' · live now'}</div>
            {show.notes && <div className="small muted" style={{ marginTop: 4 }}>{show.notes}</div>}
          </div>
          {!show.endedAt ? (
            <button className="btn no-drag" style={{ color: 'var(--premium)' }} onClick={() => {
              library.endShow()
              session.showBanner(`Ended ${show.name}. Sold ${Money.usd(combined.revenue)}, made ${Money.signed(combined.profit)}.`, false, 'success')
            }}>End session</button>
          ) : !library.activeShow && (
            <button className="btn no-drag" onClick={() => { library.resumeShow(show.id); sound.play('success') }}>Resume session</button>
          )}
        </div>
        <BucketRow bucket={combined} title="All collections" big />
      </div>
      {buckets.length > 1 && (
        <div className="card col" style={{ gap: 8 }}>
          <Eyebrow>Collections</Eyebrow>
          {buckets.map((b) => <BucketRow key={b.id} bucket={b} title={b.name} />)}
        </div>
      )}
      <div className="card col" style={{ gap: 6 }}>
        <Eyebrow>Log</Eyebrow>
        {!lines.length ? <div className="small faint">Nothing recorded yet. Sales, buys and trades you record while this session is live show up here.</div> : lines.map((line) => (
          <div key={line.id} className="row hover-row" style={{ padding: 6 }}>
            <span className="tag" style={{ width: 54, textAlign: 'center' }}>{line.kind === 'sale' ? 'Sale' : line.kind === 'buy' ? 'Buy' : 'Trade'}</span>
            <div className="grow">
              <div className="ellipsis" style={{ fontWeight: 500 }}>{line.title}</div>
              <div className="tiny faint ellipsis">{new Date(time(line.date)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}{line.detail ? ` · ${line.detail}` : ''}</div>
            </div>
            <span className={`num ${line.kind === 'buy' ? 'muted' : line.kind === 'trade' ? tone(line.amount) : ''}`} style={{ fontWeight: 600 }}>{line.kind === 'trade' ? Money.signed(line.amount) : Money.usd(line.amount)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function BucketRow({ bucket, title, big = false }: { bucket: ShowBucket; title: string; big?: boolean }) {
  return (
    <div className="row" style={{ gap: 18 }}>
      <div className="grow">
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div className="tiny faint">{bucket.units} {plural(bucket.units, 'card', 'cards')} · {bucket.saleCount} {plural(bucket.saleCount, 'sale', 'sales')}</div>
      </div>
      <div style={{ textAlign: 'right' }}><div className="eyebrow">Sold</div><div className="num" style={{ fontWeight: 700, fontSize: big ? 20 : 14 }}>{Money.usd(bucket.revenue)}</div></div>
      <div style={{ textAlign: 'right' }}><div className="eyebrow">Cost</div><div className="num muted" style={{ fontWeight: 600, fontSize: big ? 20 : 14 }}>{Money.usd(bucket.cost)}</div></div>
      <div style={{ textAlign: 'right' }}><div className="eyebrow">Profit</div><div className={`num ${tone(bucket.profit)}`} style={{ fontWeight: 700, fontSize: big ? 20 : 14 }}>{Money.signed(bucket.profit)}</div></div>
    </div>
  )
}

export function StartShowSheet() {
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const close = () => session.set('startShowSheet', false)
  return (
    <Modal onClose={close}>
      <h2>Start session</h2>
      <div className="caption">Name the vending show. Sales you record until you end the session stay in this log.</div>
      <div className="field"><input autoFocus placeholder="Show name" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="field"><input placeholder="Notes (table number, city…)" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <div className="row spread">
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn gold" disabled={!name.trim()} onClick={() => {
          const show = library.startShow(name, notes)
          if (show) {
            session.update((s) => { s.startShowSheet = false; s.selectedShowID = show.id; s.section = 'shows' })
            session.showBanner(`${show.name} is live. Sales count toward it until you end it.`, false, 'success')
          }
        }}>Start session</button>
      </div>
    </Modal>
  )
}
