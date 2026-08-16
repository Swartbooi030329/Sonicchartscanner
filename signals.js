'use strict';
/**
 * Sonic AI Signal Engine v1
 * Confluence scanner: trend structure, EMA stack, RSI momentum, ATR volatility,
 * liquidity sweeps, fair value gaps (FVG), session gaps, session context.
 * Emits: directional bias + full trade plan (entry, SL, TP1-3, pending orders).
 *
 * IMPORTANT: rule-based technical analysis on real/delayed data. Educational.
 */
const M = require('./market');

function r(x, dp) { return +x.toFixed(dp); }
function pips(x, sym) { return Math.round(Math.abs(x) / sym.pip); }

function scan(payload) {
  const { symbol: sym, candles, tf, source } = payload;
  if (!candles || candles.length < 60) return { ok: false, error: 'Not enough data yet' };

  const closes = candles.map(c => c.c);
  const n = candles.length;
  const last = candles[n - 1];
  const price = last.c;

  const e20 = M.ema(closes, 20), e50 = M.ema(closes, 50), e200 = M.ema(closes, 200);
  const rsi14 = M.rsi(closes, 14);
  const atr14 = M.atr(candles, 14);
  const ATR = atr14[atr14.length - 1] || Math.abs(price) * 0.002;
  const sw = M.swings(candles, 5);
  const fvgs = M.fairValueGaps(candles);
  const sgaps = M.sessionGaps(candles, sym);
  const sInfo = M.sessionInfo(new Date(last.t));

  // ---------- scoring ----------
  let longScore = 0, shortScore = 0;
  const reasons = [];

  // 1) EMA structure
  const e20v = e20[n - 1], e50v = e50[n - 1], e200v = e200[n - 1];
  if (e20v > e50v) { longScore += 2; reasons.push({ side: 'long', txt: `EMA20 (${r(e20v, sym.dp)}) is stacked above EMA50 (${r(e50v, sym.dp)}) — short-term trend is bullish.` }); }
  else { shortScore += 2; reasons.push({ side: 'short', txt: `EMA20 (${r(e20v, sym.dp)}) is below EMA50 (${r(e50v, sym.dp)}) — short-term trend is bearish.` }); }
  if (price > e200v) { longScore += 1; reasons.push({ side: 'long', txt: `Price is trading above the EMA200 (${r(e200v, sym.dp)}) — higher-timeframe bias supports buyers.` }); }
  else if (price < e200v) { shortScore += 1; reasons.push({ side: 'short', txt: `Price is trading below the EMA200 (${r(e200v, sym.dp)}) — higher-timeframe bias supports sellers.` }); }

  // 2) RSI momentum
  const rv = rsi14[n - 1];
  if (rv >= 55 && rv < 68) { longScore += 1.5; reasons.push({ side: 'long', txt: `RSI ${r(rv, 1)} — bullish momentum with room to run before overbought (70).` }); }
  else if (rv >= 68) { longScore += 0.5; reasons.push({ side: 'neutral', txt: `RSI ${r(rv, 1)} — strong but approaching overbought; avoid chasing, wait for pullbacks.` }); }
  else if (rv <= 45 && rv > 32) { shortScore += 1.5; reasons.push({ side: 'short', txt: `RSI ${r(rv, 1)} — bearish momentum with room to fall before oversold (30).` }); }
  else if (rv <= 32) { shortScore += 0.5; reasons.push({ side: 'neutral', txt: `RSI ${r(rv, 1)} — approaching oversold; bounce risk rising, tighten stops on shorts.` }); }
  else reasons.push({ side: 'neutral', txt: `RSI ${r(rv, 1)} — neutral momentum, no extremes.` });

  // 3) Market structure (last swing sequence)
  if (sw.highs.length >= 2 && sw.lows.length >= 2) {
    const hh = sw.highs[sw.highs.length - 1].price > sw.highs[sw.highs.length - 2].price;
    const hl = sw.lows[sw.lows.length - 1].price > sw.lows[sw.lows.length - 2].price;
    const lh = sw.highs[sw.highs.length - 1].price < sw.highs[sw.highs.length - 2].price;
    const ll = sw.lows[sw.lows.length - 1].price < sw.lows[sw.lows.length - 2].price;
    if (hh && hl) { longScore += 2; reasons.push({ side: 'long', txt: 'Market structure printing higher highs and higher lows — buyers in control of this timeframe.' }); }
    else if (lh && ll) { shortScore += 2; reasons.push({ side: 'short', txt: 'Market structure printing lower highs and lower lows — sellers in control of this timeframe.' }); }
    else reasons.push({ side: 'neutral', txt: 'Structure is in transition (possible range) — breakout direction not yet confirmed.' });
  }

  // 4) Liquidity sweep detection (last 40 candles)
  const look = candles.slice(-40);
  const nh = sw.highs.length ? sw.highs[sw.highs.length - 1].price : null;
  const nl = sw.lows.length ? sw.lows[sw.lows.length - 1].price : null;
  if (nl) {
    const swept = look.find(c => c.l < nl * (1 - 0.0005) && c.c > nl);
    if (swept && price > nl) { longScore += 1.5; reasons.push({ side: 'long', txt: `Sell-side liquidity swept below ${r(nl, sym.dp)} and price reclaimed the level — classic stop-hunt reversal footprint.` }); }
  }
  if (nh) {
    const swept = look.find(c => c.h > nh * (1 + 0.0005) && c.c < nh);
    if (swept && price < nh) { shortScore += 1.5; reasons.push({ side: 'short', txt: `Buy-side liquidity swept above ${r(nh, sym.dp)} and price fell back below — stop-hunt to the upside, distribution likely.` }); }
  }

  // 5) Fair value gaps near price
  const nearFVG = fvgs.filter(g => Math.abs((g.from + g.to) / 2 - price) < ATR * 2.5);
  for (const g of nearFVG.slice(-2)) {
    if (g.type === 'bullish' && price > g.to) { longScore += 1; reasons.push({ side: 'long', txt: `Unfilled bullish FVG between ${r(g.from, sym.dp)}–${r(g.to, sym.dp)} acting as a demand magnet below price.` }); }
    if (g.type === 'bearish' && price < g.from) { shortScore += 1; reasons.push({ side: 'short', txt: `Unfilled bearish FVG between ${r(g.from, sym.dp)}–${r(g.to, sym.dp)} acting as a supply magnet above price.` }); }
  }

  // 6) Session context
  const sesNames = { asia: 'Asia', london: 'London', ny: 'New York' };
  if (sInfo.activeSessions.length) {
    const label = sInfo.activeSessions.map(s => sesNames[s]).join(' + ');
    const vol = (sInfo.activeSessions.includes('london') || sInfo.activeSessions.includes('ny')) ? 1 : 0;
    if (vol) { reasons.push({ side: 'neutral', txt: `${label} session is live — highest liquidity window of the day; breakouts have a better follow-through rate.` }); longScore += 0.5; shortScore += 0.5; }
    else { reasons.push({ side: 'neutral', txt: `${label} session — typically slower; ranges and set-ups build here before London/NY expansion.` }); }
  } else reasons.push({ side: 'neutral', txt: 'Between sessions (dead zone) — expect choppier price action until the next session opens.' });
  if (sInfo.killzone) {
    const kzName = sInfo.killzone === 'london-kz' ? 'London Kill Zone' : 'New York Kill Zone';
    reasons.push({ side: 'neutral', txt: `${kzName} is ACTIVE — the daily move often forms in this window. Signals carry extra weight now.` });
  }

  // 7) Session gaps
  if (sgaps.length) {
    const g = sgaps[sgaps.length - 1];
    const unfilled = g.dir === 'up' ? price > g.from : price < g.from;
    if (unfilled) reasons.push({ side: 'neutral', txt: `Gap ${g.dir === 'up' ? 'UP' : 'DOWN'} of ${pips(g.size, sym)} pips at ${new Date(g.t).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })} still unfilled — price often retraces to fill gaps (${r(g.from, sym.dp)}).` });
  }

  // ---------- decision ----------
  const diff = longScore - shortScore;
  let direction = 'NEUTRAL';
  if (diff >= 2) direction = 'LONG';
  else if (diff <= -2) direction = 'SHORT';
  const confidence = Math.min(97, Math.max(35, Math.round(50 + Math.abs(diff) * 7)));

  // ---------- trade plan ----------
  const resHi = sw.highs.length ? sw.highs[sw.highs.length - 1].price : price + ATR;
  const supLo = sw.lows.length ? sw.lows[sw.lows.length - 1].price : price - ATR;
  const pad = ATR * 0.35;

  let plan = null;
  if (direction !== 'NEUTRAL') {
    const isLong = direction === 'LONG';
    const entry = price;
    const sl = isLong ? Math.min(supLo - pad, entry - ATR) : Math.max(resHi + pad, entry + ATR);
    const risk = Math.abs(entry - sl);
    const tps = isLong
      ? [entry + risk * 1.2, entry + risk * 2.2, entry + risk * 3.5]
      : [entry - risk * 1.2, entry - risk * 2.2, entry - risk * 3.5];
    plan = {
      side: direction, entryType: 'Market / zone entry',
      entry: r(entry, sym.dp), entryZone: { low: r(entry - ATR * 0.3, sym.dp), high: r(entry + ATR * 0.3, sym.dp) },
      stopLoss: r(sl, sym.dp), slPips: pips(entry - sl, sym),
      takeProfits: tps.map((t, i) => ({ label: 'TP' + (i + 1), price: r(t, sym.dp), pips: pips(t - entry, sym), rr: [1.2, 2.2, 3.5][i] })),
    };
    reasons.push({ side: direction === 'LONG' ? 'long' : 'short', txt: `Risk plan: stop ${plan.slPips} pips beyond ${isLong ? 'recent swing low' : 'recent swing high'}; targets at 1.2R / 2.2R / 3.5R — take partials, move SL to entry after TP1.` });
  }

  // ---------- pending orders (always provided) ----------
  const buyStop = Math.max(resHi + pad * 0.4, price + ATR * 0.25);
  const sellStop = Math.min(supLo - pad * 0.4, price - ATR * 0.25);
  const bullFVG = fvgs.filter(g => g.type === 'bullish' && g.to < price).pop();
  const bearFVG = fvgs.filter(g => g.type === 'bearish' && g.from > price).pop();
  const buyLimit = bullFVG ? (bullFVG.from + bullFVG.to) / 2 : price - ATR * 1.1;
  const sellLimit = bearFVG ? (bearFVG.from + bearFVG.to) / 2 : price + ATR * 1.1;

  const pending = [
    { type: 'BUY LIMIT', price: r(Math.min(buyLimit, price - ATR * 0.4), sym.dp),
      why: bullFVG ? `Limit-buy inside the unfilled bullish FVG (${r(bullFVG.from, sym.dp)}–${r(bullFVG.to, sym.dp)}) — institutional demand zone.` : `Discount pullback entry ${pips(price - buyLimit, sym)} pips below market into demand.`,
      sl: r(Math.min(buyLimit, price - ATR * 0.4) - ATR, sym.dp), tpHint: 'Targets: previous high, then TP2/TP3 of active signal.' },
    { type: 'SELL LIMIT', price: r(Math.max(sellLimit, price + ATR * 0.4), sym.dp),
      why: bearFVG ? `Limit-sell inside the unfilled bearish FVG (${r(bearFVG.from, sym.dp)}–${r(bearFVG.to, sym.dp)}) — institutional supply zone.` : `Premium rally entry ${pips(sellLimit - price, sym)} pips above market into supply.`,
      sl: r(Math.max(sellLimit, price + ATR * 0.4) + ATR, sym.dp), tpHint: 'Targets: previous low, then downside TPs of active signal.' },
    { type: 'BUY STOP', price: r(buyStop, sym.dp),
      why: `Breakout continuation above ${r(resHi, sym.dp)} swing high — triggers only if buyers prove control (London/NY volume preferred).`,
      sl: r(buyStop - ATR, sym.dp), tpHint: 'Targets: measured move 1.2R / 2.2R / 3.5R from trigger.' },
    { type: 'SELL STOP', price: r(sellStop, sym.dp),
      why: `Breakdown continuation below ${r(supLo, sym.dp)} swing low — triggers only if sellers prove control.`,
      sl: r(sellStop + ATR, sym.dp), tpHint: 'Targets: measured move 1.2R / 2.2R / 3.5R from trigger.' },
  ];

  // AI-style summary
  const active = sInfo.activeSessions.map(s => sesNames[s]).join(' + ') || 'no major';
  const summary = direction === 'NEUTRAL'
    ? `SONIC AI verdict: NO-TRADE / WAIT on ${sym.name} (${tf}). Long edge ${longScore.toFixed(1)} vs short edge ${shortScore.toFixed(1)} is too close — capital protection mode. Best action: place the OCO breakout plan (Buy Stop ${r(buyStop, sym.dp)} / Sell Stop ${r(sellStop, sym.dp)}) and let the ${active} session decide.`
    : `SONIC AI verdict: ${direction} ${sym.name} (${tf}) with ${confidence}% confluence confidence. ${direction === 'LONG' ? 'Buyers' : 'Sellers'} hold the edge (${Math.max(longScore, shortScore).toFixed(1)} vs ${Math.min(longScore, shortScore).toFixed(1)}) during the ${active} session window. Execute per risk plan; invalidation at ${plan.stopLoss}.`;

  return {
    ok: true, symbol: sym, tf, source, generatedAt: new Date().toISOString(),
    price: r(price, sym.dp), atr: r(ATR, sym.dp), rsi: r(rv, 1),
    session: sInfo, direction, confidence,
    score: { long: +longScore.toFixed(1), short: +shortScore.toFixed(1) },
    plan, pending, reasons, fvgCount: fvgs.length, gapInfo: sgaps.slice(-2), summary,
    levels: { resistance: r(resHi, sym.dp), support: r(supLo, sym.dp) },
  };
}

module.exports = { scan };
