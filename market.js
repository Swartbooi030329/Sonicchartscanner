'use strict';
/**
 * Market data feed + indicator math for Sonic.Chart.Scanner
 * Primary source: Yahoo Finance (real, delayed). Fallback: synthetic feed
 * so the platform never goes dark if the upstream feed hiccups.
 */

const FX = (id, jpy = false) => ({ id, yahoo: id + '=X', name: id.slice(0, 3) + '/' + id.slice(3), cat: 'Forex', pip: jpy ? 0.01 : 0.0001, dp: jpy ? 3 : 5 });
const SYMBOLS = [
  // ----- ALL Forex majors -----
  FX('EURUSD'), FX('GBPUSD'), FX('USDJPY', true), FX('AUDUSD'), FX('USDCAD'), FX('USDCHF'), FX('NZDUSD'),
  // ----- ALL Forex crosses (every combination of the 8 majors) -----
  FX('EURGBP'), FX('EURJPY', true), FX('EURAUD'), FX('EURCAD'), FX('EURCHF'), FX('EURNZD'),
  FX('GBPJPY', true), FX('GBPAUD'), FX('GBPCAD'), FX('GBPCHF'), FX('GBPNZD'),
  FX('AUDJPY', true), FX('AUDCAD'), FX('AUDCHF'), FX('AUDNZD'),
  FX('CADJPY', true), FX('CADCHF'),
  FX('CHFJPY', true),
  FX('NZDJPY', true), FX('NZDCAD'), FX('NZDCHF'),
  // ----- Rand pairs (home market) -----
  { id: 'USDZAR', yahoo: 'USDZAR=X', name: 'USD/ZAR', cat: 'Forex', pip: 0.0001, dp: 4 },
  { id: 'EURZAR', yahoo: 'EURZAR=X', name: 'EUR/ZAR', cat: 'Forex', pip: 0.0001, dp: 4 },
  { id: 'GBPZAR', yahoo: 'GBPZAR=X', name: 'GBP/ZAR', cat: 'Forex', pip: 0.0001, dp: 4 },
  { id: 'ZARJPY', yahoo: 'ZARJPY=X', name: 'ZAR/JPY', cat: 'Forex', pip: 0.01, dp: 3 },
  // Metals
  { id: 'XAUUSD', yahoo: 'GC=F',    name: 'Gold',        cat: 'Metals', pip: 0.1,  dp: 2 },
  { id: 'XAGUSD', yahoo: 'SI=F',    name: 'Silver',      cat: 'Metals', pip: 0.01, dp: 3 },
  // Oil / energy
  { id: 'WTI',    yahoo: 'CL=F',    name: 'Crude Oil WTI',   cat: 'Oil', pip: 0.01, dp: 2 },
  { id: 'BRENT',  yahoo: 'BZ=F',    name: 'Brent Oil',       cat: 'Oil', pip: 0.01, dp: 2 },
  { id: 'NATGAS', yahoo: 'NG=F',    name: 'Natural Gas',     cat: 'Oil', pip: 0.001, dp: 3 },
  // Indices
  { id: 'US30',   yahoo: '^DJI',    name: 'US30 (Dow)',      cat: 'Indices', pip: 1, dp: 1 },
  { id: 'NAS100', yahoo: '^NDX',    name: 'NAS100 (Nasdaq)', cat: 'Indices', pip: 1, dp: 1 },
  { id: 'SPX500', yahoo: '^GSPC',   name: 'S&P 500',         cat: 'Indices', pip: 1, dp: 2 },
  // Crypto
  { id: 'BTCUSD', yahoo: 'BTC-USD', name: 'Bitcoin',   cat: 'Crypto', pip: 1, dp: 1 },
  { id: 'ETHUSD', yahoo: 'ETH-USD', name: 'Ethereum',  cat: 'Crypto', pip: 1, dp: 2 },
  { id: 'SOLUSD', yahoo: 'SOL-USD', name: 'Solana',    cat: 'Crypto', pip: 1, dp: 2 },
  { id: 'XRPUSD', yahoo: 'XRP-USD', name: 'XRP',       cat: 'Crypto', pip: 0.0001, dp: 4 },
];

// Native Yahoo intervals for 1m–30m and 1h/1d/1wk; higher/exotic TFs aggregated from native.
const TF_MAP = { '1m': { interval: '1m', range: '1d', sec: 60 },
                 '2m': { interval: '2m', range: '1d', sec: 120 },
                 '3m': { interval: '1m', range: '1d', sec: 180, aggregate: 3 },
                 '5m': { interval: '5m', range: '1d', sec: 300 },
                 '15m': { interval: '15m', range: '5d', sec: 900 },
                 '30m': { interval: '30m', range: '1mo', sec: 1800 },
                 '45m': { interval: '15m', range: '1mo', sec: 2700, aggregate: 3 },
                 '1h': { interval: '60m', range: '1mo', sec: 3600 },
                 '2h': { interval: '60m', range: '3mo', sec: 7200, aggregate: 2 },
                 '3h': { interval: '60m', range: '3mo', sec: 10800, aggregate: 3 },
                 '4h': { interval: '60m', range: '3mo', sec: 14400, aggregate: 4 },
                 '1d': { interval: '1d', range: '6mo', sec: 86400 },
                 '1wk': { interval: '1wk', range: '5y', sec: 604800 } };

// ---- simple in-memory cache (per symbol+tf) ----
const cache = new Map();
const CACHE_MS = 25000;

// ---- sessions in Africa/Johannesburg time ----
const SESSIONS = [
  { id: 'asia',   name: 'Asia Session',     from: 1.0,  to: 9.0,  color: '#7c5cff' },
  { id: 'london', name: 'London Session',   from: 9.0,  to: 17.5, color: '#00e5ff' },
  { id: 'ny',     name: 'New York Session', from: 14.0, to: 22.5, color: '#ff3df0' },
];
const KILLZONES = [
  { id: 'london-kz', name: 'London Kill Zone', from: 9.0,  to: 11.0 },
  { id: 'ny-kz',     name: 'New York Kill Zone', from: 14.0, to: 16.5 },
];

function sastHour(date = new Date()) {
  const sast = new Date(date.toLocaleString('en-US', { timeZone: 'Africa/Johannesburg' }));
  return sast.getHours() + sast.getMinutes() / 60;
}

function sessionInfo(now = new Date()) {
  const h = sastHour(now);
  const active = SESSIONS.filter(s => h >= s.from && h < s.to);
  const kz = KILLZONES.find(k => h >= k.from && h < k.to) || null;
  return { sastHour: +h.toFixed(2), activeSessions: active.map(s => s.id), killzone: kz ? kz.id : null };
}

// ---- Yahoo fetch ----
async function fetchYahoo(yahooSym, tf) {
  const { interval, range } = TF_MAP[tf] || TF_MAP['15m'];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error('Yahoo ' + res.status);
  const j = await res.json();
  const r = j.chart && j.chart.result && j.chart.result[0];
  if (!r || !r.timestamp || !r.timestamp.length) throw new Error('empty chart');
  const q = r.indicators.quote[0];
  let candles = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    if (q.open[i] == null || q.close[i] == null) continue;
    candles.push({ t: r.timestamp[i] * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume && q.volume[i] || 0 });
  }
  const agg = (TF_MAP[tf] || {}).aggregate;
  if (agg && agg > 1) candles = aggregate(candles, agg);
  return candles;
}

function aggregate(candles, n) {
  const out = [];
  for (let i = 0; i + n <= candles.length; i += n) {
    const g = candles.slice(i, i + n);
    out.push({ t: g[0].t, o: g[0].o, h: Math.max(...g.map(x => x.h)), l: Math.min(...g.map(x => x.l)), c: g[g.length - 1].c, v: g.reduce((s, x) => s + x.v, 0) });
  }
  return out;
}

// ---- synthetic fallback (only if upstream fails) ----
function synthetic(sym, tf) {
  const sec = (TF_MAP[tf] || TF_MAP['15m']).sec;
  let seed = 0; for (const ch of sym.id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const base = { Forex: 1.1, Metals: 2350, Oil: 80, Indices: 39000, Crypto: 64000 }[sym.cat] || 100;
  const start = base * (0.8 + (seed % 100) / 250);
  const candles = []; let price = start; const now = Date.now();
  for (let i = 400; i >= 0; i--) {
    const t = now - i * sec * 1000;
    const drift = Math.sin((seed + i) / 18) * 0.0009;
    const o = price; const c = o * (1 + drift + (Math.random() - 0.5) * 0.0012);
    const h = Math.max(o, c) * (1 + Math.random() * 0.0006);
    const l = Math.min(o, c) * (1 - Math.random() * 0.0006);
    candles.push({ t, o, h, l, c, v: 0 });
    price = c;
  }
  return candles;
}

async function getCandles(symbolId, tf) {
  const sym = SYMBOLS.find(s => s.id === symbolId);
  if (!sym) throw new Error('Unknown symbol ' + symbolId);
  const key = symbolId + ':' + tf;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.payload;
  let candles, source = 'live';
  try { candles = await fetchYahoo(sym.yahoo, tf); }
  catch (e) { candles = synthetic(sym, tf); source = 'fallback'; }
  const payload = { symbol: sym, tf, candles, source };
  cache.set(key, { at: Date.now(), payload });
  return payload;
}

// ---- indicator math ----
function ema(vals, p) {
  const k = 2 / (p + 1); const out = []; let prev = vals[0];
  for (let i = 0; i < vals.length; i++) { prev = i === 0 ? vals[0] : vals[i] * k + prev * (1 - k); out.push(prev); }
  return out;
}
function rsi(closes, p = 14) {
  const out = new Array(closes.length).fill(50);
  let g = 0, l = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (i <= p) { d > 0 ? g += d / p : l -= d / p; if (i === p) out[i] = 100 - 100 / (1 + (l === 0 ? 100 : g / l)); }
    else { g = (g * (p - 1) + Math.max(d, 0)) / p; l = (l * (p - 1) + Math.max(-d, 0)) / p; out[i] = 100 - 100 / (1 + (l === 0 ? 100 : g / l)); }
  }
  return out;
}
function atr(candles, p = 14) {
  const trs = [0];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], pc = candles[i - 1].c;
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc)));
  }
  const out = []; let prev = trs[1] || 0;
  for (let i = 1; i < trs.length; i++) { prev = i <= p ? (prev * (i - 1) + trs[i]) / i : (prev * (p - 1) + trs[i]) / p; out.push(prev); }
  return out;
}
function swings(candles, look = 5) {
  const highs = [], lows = [];
  for (let i = look; i < candles.length - look; i++) {
    let isH = true, isL = true;
    for (let k = 1; k <= look; k++) {
      if (candles[i].h < candles[i - k].h || candles[i].h < candles[i + k].h) isH = false;
      if (candles[i].l > candles[i - k].l || candles[i].l > candles[i + k].l) isL = false;
    }
    if (isH) highs.push({ i, price: candles[i].h });
    if (isL) lows.push({ i, price: candles[i].l });
  }
  return { highs: highs.slice(-6), lows: lows.slice(-6) };
}
function fairValueGaps(candles) {
  const gaps = [];
  const n = candles.length;
  for (let i = Math.max(2, n - 120); i < n; i++) {
    const a = candles[i - 2], b = candles[i - 1], c = candles[i];
    if (c.l > a.h) gaps.push({ type: 'bullish', from: a.h, to: c.l, i });   // up gap
    if (c.h < a.l) gaps.push({ type: 'bearish', from: c.h, to: a.l, i });   // down gap
  }
  return gaps.slice(-6);
}
function sessionGaps(candles, sym) {
  // gap between consecutive trading sessions (open vs prior close)
  const out = [];
  for (let i = Math.max(1, candles.length - 150); i < candles.length; i++) {
    const pc = candles[i - 1].c, o = candles[i].o;
    const gap = o - pc;
    const atrish = candles[i].h - candles[i].l || Math.abs(pc) * 0.001;
    if (Math.abs(gap) > atrish * 1.6 && Math.abs(gap) > sym.pip * 8) {
      out.push({ i, t: candles[i].t, from: pc, to: o, size: gap, dir: gap > 0 ? 'up' : 'down' });
    }
  }
  return out.slice(-4);
}

module.exports = { SYMBOLS, SESSIONS, KILLZONES, TF_MAP, sessionInfo, sastHour, getCandles, ema, rsi, atr, swings, fairValueGaps, sessionGaps };
