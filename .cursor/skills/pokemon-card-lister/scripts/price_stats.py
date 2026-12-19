#!/usr/bin/env python3
"""
Condition-adjusted market price with outlier rejection.

Input JSON: list of comps, each
  {"price": 12.5, "currency": "USD", "condition": "NM|LP|MP|HP|DMG|null",
   "date": "2026-10-30", "source": "ebay sold", "type": "sold|listed",
   "shipping": 0.0, "graded": false, "lot": false, "damaged": false}

Usage:
  python price_stats.py comps.json --target-condition LP --currency AUD \
      --fx USD=1.52 --fx JPY=0.0100 [--window-days 90] [--markup 0.0] [--min-price 0.5]

--fx CODE=RATE means 1 CODE = RATE units of --currency. Always fetch live rates.

Method
  1. Drop graded / lot / damaged comps and non-positive prices. Add shipping if given.
  2. Convert to the target currency.
  3. Keep comps in --window-days (widen to 2x if fewer than 3 survive).
  4. Listed (asking) prices are discounted (default 0.85); they only count if there are
     fewer than 3 sold comps, and confidence is capped at "low"/"medium".
  5. Normalise each comp to Near Mint equivalent: price / multiplier[comp condition]
     (unknown condition is treated as NM).
  6. Reject outliers on log(price) with a modified z-score (median/MAD), threshold 3.5.
     If MAD == 0, reject anything beyond +/-50% of the median.
  7. NM-equivalent estimate = median of survivors. Target price = estimate * multiplier[target].
  8. list_price = target price * (1 + markup), floored at --min-price, rounded to 0.05.
"""
import argparse
import json
import math
import statistics as st
import sys
from datetime import date, datetime

DEFAULT_MULT = {"NM": 1.00, "LP": 0.85, "MP": 0.70, "HP": 0.50, "DMG": 0.30}


def parse_date(s):
    if not s:
        return None
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(s[:10], fmt).date()
        except ValueError:
            pass
    return None


def modified_z(logs):
    med = st.median(logs)
    mad = st.median([abs(x - med) for x in logs])
    return med, mad


def analyse(comps, target, currency, fx, window_days=90, mult=None, listed_discount=0.85,
            markup=0.0, min_price=0.0, today=None):
    mult = {**DEFAULT_MULT, **(mult or {})}
    today = today or date.today()
    rate = {currency.upper(): 1.0, **{k.upper(): v for k, v in fx.items()}}
    notes, excluded = [], []

    usable = []
    for c in comps:
        reason = None
        if c.get("graded"):
            reason = "graded"
        elif c.get("lot"):
            reason = "lot/bundle"
        elif c.get("damaged") and target != "DMG":
            reason = "damaged"
        elif not c.get("price") or float(c["price"]) <= 0:
            reason = "no price"
        else:
            cur = (c.get("currency") or currency).upper()
            if cur not in rate:
                reason = f"no FX rate for {cur}"
        if reason:
            excluded.append({**c, "excluded": reason})
            continue
        cur = (c.get("currency") or currency).upper()
        price = (float(c["price"]) + float(c.get("shipping") or 0)) * rate[cur]
        cond = (c.get("condition") or "NM").upper()
        if cond not in mult:
            cond = "NM"
        typ = (c.get("type") or "sold").lower()
        if typ == "listed":
            price *= listed_discount
        usable.append({**c, "_price": price, "_cond": cond, "_type": typ,
                       "_date": parse_date(c.get("date"))})

    def in_window(days):
        return [u for u in usable if u["_date"] is None or (today - u["_date"]).days <= days]

    pool = in_window(window_days)
    if len(pool) < 3:
        pool = in_window(window_days * 2)
        if len(pool) >= 3:
            notes.append(f"window widened to {window_days * 2} days")

    sold = [u for u in pool if u["_type"] == "sold"]
    if len(sold) >= 3:
        pool = sold
        basis = "sold"
    else:
        basis = "sold+listed" if sold else "listed"
        if pool:
            notes.append("fewer than 3 sold comps; asking prices included at a discount")

    result = {"target_condition": target, "currency": currency, "basis": basis,
              "comps_in": len(comps), "excluded": [
                  {"price": e.get("price"), "source": e.get("source"), "why": e["excluded"]}
                  for e in excluded]}

    if len(pool) < 3:
        result.update({"market_price": None, "list_price": None, "confidence": "none",
                       "comps_used": len(pool), "outliers_dropped": [],
                       "notes": notes + ["fewer than 3 usable comps: leave price blank and flag for manual pricing"]})
        return result

    nm = [u["_price"] / mult[u["_cond"]] for u in pool]
    logs = [math.log(x) for x in nm]
    med, mad = modified_z(logs)
    kept, dropped = [], []
    for u, x, lg in zip(pool, nm, logs):
        if mad > 0:
            z = 0.6745 * (lg - med) / mad
            bad = abs(z) > 3.5
        else:
            m = math.exp(med)
            bad = abs(x - m) > 0.5 * m
        (dropped if bad else kept).append((u, x))

    if len(kept) < 3:  # MAD rejected too much, so be conservative: keep everything and flag
        kept, dropped = list(zip(pool, nm)), []
        notes.append("outlier filter would leave <3 comps; kept all, treat as low confidence")

    est = st.median([x for _, x in kept])
    vals = [x for _, x in kept]
    cv = (st.pstdev(vals) / st.mean(vals)) if len(vals) > 1 and st.mean(vals) else 0
    n_sold = sum(1 for u, _ in kept if u["_type"] == "sold")
    if n_sold >= 8 and cv < 0.25:
        conf = "high"
    elif n_sold >= 4 and cv < 0.45:
        conf = "medium"
    else:
        conf = "low"
    if basis == "listed":
        conf = "low"
    elif basis == "sold+listed" and conf == "high":
        conf = "medium"

    market = est * mult[target]
    listp = max(market * (1 + markup), min_price)
    listp = round(listp / 0.05) * 0.05

    result.update({
        "nm_equivalent": round(est, 2),
        "market_price": round(market, 2),
        "list_price": round(listp, 2),
        "low": round(min(vals) * mult[target], 2),
        "high": round(max(vals) * mult[target], 2),
        "spread_cv": round(cv, 3),
        "confidence": conf,
        "comps_used": len(kept),
        "outliers_dropped": [{"price": round(x * mult[target], 2), "source": u.get("source"),
                              "date": u.get("date")} for u, x in dropped],
        "notes": notes,
    })
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("comps")
    ap.add_argument("--target-condition", default="NM", choices=list(DEFAULT_MULT))
    ap.add_argument("--currency", default="AUD")
    ap.add_argument("--fx", action="append", default=[], help="CODE=RATE (1 CODE = RATE <currency>)")
    ap.add_argument("--window-days", type=int, default=90)
    ap.add_argument("--markup", type=float, default=0.0)
    ap.add_argument("--min-price", type=float, default=0.0)
    ap.add_argument("--listed-discount", type=float, default=0.85)
    ap.add_argument("--mult", help='JSON override, e.g. \'{"LP":0.8,"MP":0.6}\'')
    ap.add_argument("--today", help="YYYY-MM-DD (for testing)")
    a = ap.parse_args()

    fx = {}
    for item in a.fx:
        k, v = item.split("=")
        fx[k.upper()] = float(v)
    comps = json.load(open(a.comps))
    out = analyse(comps, a.target_condition.upper(), a.currency.upper(), fx, a.window_days,
                  json.loads(a.mult) if a.mult else None, a.listed_discount, a.markup,
                  a.min_price, parse_date(a.today) if a.today else None)
    json.dump(out, sys.stdout, indent=2)
    print()


if __name__ == "__main__":
    main()
