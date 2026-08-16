'use strict';
/**
 * Live economic calendar (FOMC, NFP, CPI, PPI, rate decisions, GDP…)
 * Layer 1: live ForexFactory-mirror JSON feed (cached 60 min, persisted to disk)
 * Layer 2: curl fallback (some IPs rate-limit node fetch but allow curl)
 * Layer 3: built-in forward schedule of flagship releases so the board never goes blank
 *          (FOMC dates are officially published; NFP = first Friday, CPI/PPI = mid-month —
 *          these are flagged `scheduled:true` so users verify exact times on the feed day)
 * All times delivered in SAST.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const DISK = path.join(process.env.SONIC_DATA_DIR || path.join(__dirname, '..'), 'news-cache.json');

let cache = { at: 0, events: [] };
const CACHE_MS = 60 * 60 * 1000;
try { const d = JSON.parse(fs.readFileSync(DISK, 'utf8')); if (d.events && d.events.length) cache = d; } catch (e) {}

const KEY_EVENTS = ['fomc', 'non-farm', 'nfp', 'cpi', 'ppi', 'interest rate', 'rate decision', 'fed', 'ecb', 'boe', 'gdp', 'powell'];
const INSTR = {
  USD: ['All USD pairs', 'XAU/USD + XAG/USD', 'US Oil', 'US30 · NAS100 · SPX500', 'BTC · ETH'],
  EUR: ['All EUR pairs', 'GER40'], GBP: ['All GBP pairs', 'GBP/ZAR'], JPY: ['All JPY pairs'],
  ZAR: ['USD/ZAR', 'EUR/ZAR', 'GBP/ZAR'], AUD: ['All AUD pairs'], NZD: ['All NZD pairs'],
  CAD: ['All CAD pairs', 'US Oil'], CHF: ['All CHF pairs'], CNY: ['AUD pairs', 'NZD pairs'],
};

const fetchText = u => new Promise(res => {
  execFile('curl', ['-s', '-m', '12', '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36', u],
    (err, stdout) => res(err ? null : stdout));
});

async function loadJSON(u) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json,text/plain,*/*' }, signal: AbortSignal.timeout(9000) });
    if (r.ok) { const j = await r.json(); if (Array.isArray(j) && j.length) return j; }
  } catch (e) { /* fall through to curl */ }
  const txt = await fetchText(u);
  if (txt && txt.startsWith('[')) { try { const j = JSON.parse(txt); if (j.length) return j; } catch (e) {} }
  return null;
}

async function load() {
  if (Date.now() - cache.at < CACHE_MS && cache.events.length) return cache.events;
  const now = Date.now();
  for (const host of ['https://nfs.faireconomy.media', 'https://cdn-nfs.faireconomy.media']) {
    const thisWeek = await loadJSON(host + '/ff_calendar_thisweek.json');
    if (thisWeek) {
      let events = thisWeek;
      if (!thisWeek.some(e => Date.parse(e.date) > now)) {
        const nw = await loadJSON(host + '/ff_calendar_nextweek.json');
        if (nw) events = thisWeek.concat(nw);
      }
      cache = { at: now, events };
      try { fs.writeFileSync(DISK, JSON.stringify(cache)); } catch (e) {}
      return events;
    }
  }
  return cache.events; // possibly stale — still better than nothing
}

// ---------- Layer 3: built-in forward schedule of flagship US releases ----------
function zonedTs(y, m, d, H, Mi, zone) {
  let guess = Date.UTC(y, m - 1, d, H, Mi);
  const fmtParts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  for (let i = 0; i < 2; i++) {
    const p = {}; fmtParts.formatToParts(new Date(guess)).forEach(x => p[x.type] = +x.value);
    guess += Date.UTC(y, m - 1, d, H, Mi) - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return guess;
}
function builtinSchedule() {
  const out = [];
  const now = new Date();
  for (let off = 0; off < 4; off++) {           // current month + next 3
    const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + off, 1));
    const y = base.getUTCFullYear(), mo = base.getUTCMonth();
    // NFP — first Friday of month, 08:30 New York
    const d1 = new Date(Date.UTC(y, mo, 1));
    const firstFri = 1 + ((5 - d1.getUTCDay() + 7) % 7);
    out.push({ title: 'Non-Farm Employment Change (NFP)', country: 'USD', date: new Date(zonedTs(y, mo + 1, firstFri, 8, 30, 'America/New_York')).toISOString(), impact: 'High', forecast: '', previous: '', scheduled: true });
    // CPI — typically ~12th of month, 08:30 ET / PPI — ~13th (never weekends: shift to next weekday)
    let prevDay = null;
    for (const [title, day] of [['CPI m/m (Inflation)', 12], ['PPI m/m (Producer Prices)', 13]]) {
      let dd = day; const wd = new Date(Date.UTC(y, mo, dd)).getUTCDay();
      if (wd === 6) dd += 2; else if (wd === 0) dd += 1;   // never weekends
      if (dd === prevDay) dd += 1;                          // CPI & PPI never share a day
      if (new Date(Date.UTC(y, mo, dd)).getUTCDay() === 6) dd += 2;
      prevDay = dd;
      out.push({ title, country: 'USD', date: new Date(zonedTs(y, mo + 1, dd, 8, 30, 'America/New_York')).toISOString(), impact: 'High', forecast: '', previous: '', scheduled: true });
    }
  }
  // FOMC — officially published 2025/2026 decision dates, statement 14:00 ET (day 2 of meeting)
  const FOMC = [[2025, 12, 10], [2026, 1, 28], [2026, 3, 18], [2026, 4, 29], [2026, 6, 17], [2026, 7, 29], [2026, 9, 16], [2026, 10, 28], [2026, 12, 9]];
  for (const [y, m, d] of FOMC)
    out.push({ title: 'FOMC Statement + Federal Funds Rate', country: 'USD', date: new Date(zonedTs(y, m, d, 14, 0, 'America/New_York')).toISOString(), impact: 'High', forecast: '', previous: '', scheduled: true });
  return out;
}

const fmtSAST = ts => new Date(ts).toLocaleString('en-ZA', {
  timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});

/** All of today's events (incl. just-released, shown up to 8h back) plus the future — high + medium impact. */
async function upcoming() {
  const arr = await load();
  const now = Date.now();
  const out = []; const seen = new Set();
  const push = e => {
    const impact = e.impact || '';
    if (!/high|medium/i.test(impact)) return;
    const t = Date.parse(e.date);
    if (Number.isNaN(t)) return;
    const mins = (t - now) / 60000;
    if (mins < -480 || mins > 45 * 24 * 60) return;
    const k = e.title + '|' + new Date(t).toISOString().slice(0, 10);
    if (seen.has(k)) return; seen.add(k);
    out.push({
      title: e.title, currency: e.country, impact: /high/i.test(impact) ? 'HIGH' : 'MED',
      at: t, timeSAST: fmtSAST(t), minutesUntil: Math.round(mins),
      forecast: e.forecast || '—', previous: e.previous || '—', actual: e.actual || '',
      key: KEY_EVENTS.some(k => (e.title || '').toLowerCase().includes(k)),
      instruments: INSTR[e.country] || [e.country + ' pairs'],
      scheduled: !!e.scheduled,
    });
  };
  arr.forEach(push);
  if (!out.some(e => e.minutesUntil > 0)) builtinSchedule().forEach(push);   // only pad forward when feed has nothing ahead
  out.sort((a, b) => a.at - b.at);
  return out;
}

/** Which currencies a scanned symbol is sensitive to. */
function currenciesOf(sym) {
  const id = sym.id;
  if (id.startsWith('XAU') || id.startsWith('XAG')) return ['USD'];
  const special = { WTI: ['USD', 'CAD'], USOIL: ['USD', 'CAD'], BRENT: ['USD'], UKOIL: ['USD'],
    NATGAS: ['USD', 'CAD'], US30: ['USD'], NAS100: ['USD'], SPX500: ['USD'], GER40: ['EUR'],
    BTCUSD: ['USD'], ETHUSD: ['USD'], SOLUSD: ['USD'], XRPUSD: ['USD'], BNBUSD: ['USD'], DOGEUSD: ['USD'] };
  if (special[id]) return special[id];
  if (/^[A-Z]{6}$/.test(id)) return [id.slice(0, 3), id.slice(3)];
  return ['USD'];
}

/** Events relevant to a symbol within a ±4h trading window. */
function forSymbol(events, sym, windowMin = 240) {
  const cur = currenciesOf(sym);
  return events.filter(n => cur.includes(n.currency) && !n.scheduled && n.minutesUntil >= -30 && n.minutesUntil <= windowMin);
}

module.exports = { upcoming, forSymbol };
