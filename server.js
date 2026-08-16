'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { state, save } = require('./db');
const market = require('./market');
const signals = require('./signals');
const news = require('./news');

const app = express();
app.set('trust proxy', 1);                 // Render/Cloudflare terminate TLS upstream — needed for correct callback URLs
app.disable('x-powered-by');
app.use((req, res, next) => {              // lightweight security headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '256kb', verify: (req, res, buf) => { req.rawBody = buf; } })); // raw body needed for Paystack webhook HMAC
app.use(express.urlencoded({ extended: true }));
// Frontend can live in a public/ folder OR (flat GitHub upload) at the repo root — sniff it:
const STATIC_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html')) ? path.join(__dirname, 'public') : __dirname;
if (STATIC_DIR === __dirname) {
  // flat layout: serve ONLY the known frontend files (never server code/data)
  const FLAT = ['index.html', 'app.js', 'styles.css', 'sw.js', 'manifest.webmanifest',
                'sonic-bot.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'favicon.ico'];
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
                 '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon' };
  for (const f of FLAT) {
    const fp = path.join(__dirname, f);
    if (!fs.existsSync(fp)) continue;
    const type = MIME[path.extname(f)] || 'application/octet-stream';
    app.get('/' + f, (req, res) => { res.setHeader('Content-Type', type); fs.createReadStream(fp).pipe(res); });
  }
} else {
  app.use(express.static(STATIC_DIR));
}

const PORT = process.env.PORT || 3000;
const WHATSAPP = process.env.SONIC_WHATSAPP || '27753958316'; // 075 395 8316
const PRICE_WEEK = Number(process.env.SONIC_PRICE_WEEK || 200);
// PREVIEW MODE: while building/testing, scanner is open to all signed-in users
// and owner auto-login is offered. Set SONIC_PREVIEW=off to restore the hard paywall.
const PREVIEW = (process.env.SONIC_PREVIEW || 'on') !== 'off';
// Paystack (card + instant EFT, weekly recurring) — live only when BOTH env vars are set.
const PAYSTACK = {
  secret: process.env.PAYSTACK_SECRET_KEY || '',
  plan:   process.env.PAYSTACK_PLAN_CODE || '',
};
const paystackReady = () => !!(PAYSTACK.secret && PAYSTACK.plan);

// ---------------- auth helpers ----------------
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const hashEq = (pw, salt, expect) => {
  const a = Buffer.from(hash(pw, salt), 'hex'), b = Buffer.from(expect, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// ---- tiny in-memory rate limiter (brute-force protection on auth endpoints) ----
const rlHits = new Map();
function rateLimit(bucket, max, windowMs) {
  const now = Date.now();
  const arr = (rlHits.get(bucket) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) { rlHits.set(bucket, arr); return false; }
  arr.push(now); rlHits.set(bucket, arr); return true;
}
setInterval(() => { // prune limiter buckets + expired sessions hourly
  const now = Date.now();
  for (const [k, arr] of rlHits) { const keep = arr.filter(t => now - t < 15 * 60000); keep.length ? rlHits.set(k, keep) : rlHits.delete(k); }
  let dirty = false;
  for (const t of Object.keys(state.sessions)) if (state.sessions[t].exp < now) { delete state.sessions[t]; dirty = true; }
  if (dirty) save();
}, 3600000);
const id = () => crypto.randomBytes(12).toString('hex');
const token = () => crypto.randomBytes(24).toString('hex');
const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
// Normalise every SA format ("075 395 8316", "27753958316", "+27 75…", "75 395 8316") to one
// canonical international form (+27753958316) so no format ever locks a user out.
const normPhone = s => {
  let d = String(s).replace(/[^\d]/g, '');
  if (d.startsWith('0027')) d = d.slice(2);            // 0027… → 27…
  if (d.startsWith('27') && d.length === 11) return '+' + d;
  if (d.startsWith('0') && d.length === 10) return '+27' + d.slice(1);
  if (d.length === 9 && /^[6-8]/.test(d)) return '+27' + d;   // “753958316”
  return s.startsWith('+') ? '+' + d : '+' + d;
};

function findUser(identifier) {
  const t = identifier.trim();
  const phone = isEmail(t) ? null : normPhone(t);
  if (!phone) return state.users.find(u => u.identifier === t.toLowerCase());
  const digits = s => String(s).replace(/[^\d]/g, '');
  const p = phone, d = digits(phone);
  // match canonical, local (0…), leading-27, and legacy un-normalised storage
  return state.users.find(u =>
    u.identifier === p || u.identifier === p.replace('+27', '0') ||
    (digits(u.identifier) === d) || (digits(u.identifier) === '0' + d.slice(2)));
}
function publicUser(u) {
  const sub = state.subs[u.id];
  return { id: u.id, name: u.name, identifier: u.identifier, kind: u.kind,
           createdAt: u.createdAt, owner: u.owner === true,
           subscription: u.owner === true || (sub && sub.activeUntil > Date.now())
             ? { active: true, expiresAt: u.owner ? null : sub.activeUntil, plan: u.owner ? 'OWNER' : sub.plan, owner: u.owner === true }
             : { active: false } };
}
function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '') || (req.query && req.query.t) || '';
  const s = state.sessions[t];
  if (!s || s.exp < Date.now()) return res.status(401).json({ error: 'Please sign in.' });
  const u = state.users.find(x => x.id === s.u);
  if (!u) return res.status(401).json({ error: 'Account not found.' });
  req.user = u; req.token = t; next();
}
function requireSub(req, res, next) {
  if (PREVIEW) return next();                     // preview mode: any signed-in user gets in
  if (req.user.owner === true) return next();     // owner bypasses the paywall permanently
  const sub = state.subs[req.user.id];
  if (!sub || sub.activeUntil <= Date.now())
    return res.status(402).json({ error: 'Active weekly subscription required (R' + PRICE_WEEK + '/week).', code: 'SUB_REQUIRED' });
  next();
}

// ---------------- auth routes ----------------
app.post('/api/auth/signup', (req, res) => {
  try {
    if (!rateLimit('su:' + req.ip, 10, 10 * 60000)) return res.status(429).json({ error: 'Too many attempts — wait a few minutes and try again.' });
    const { name, identifier, password } = req.body || {};
    if (!name || name.trim().length < 2) return res.status(400).json({ error: 'Please enter your full name.' });
    if (!identifier || !identifier.trim()) return res.status(400).json({ error: 'Enter your email address or phone number.' });
    if (!password || password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

    const raw = identifier.trim();
    const kind = isEmail(raw) ? 'email' : 'phone';
    const clean = kind === 'email' ? raw.toLowerCase() : normPhone(raw);
    if (kind === 'phone' && clean.replace(/\D/g, '').length < 9)
      return res.status(400).json({ error: 'That phone number looks too short — include the full number, e.g. 075 395 8316.' });
    if (findUser(raw)) return res.status(409).json({ error: 'An account with this ' + kind + ' already exists — sign in instead.' });

    const salt = crypto.randomBytes(8).toString('hex');
    const u = { id: id(), name: name.trim(), identifier: clean, kind, salt, hash: hash(password, salt), createdAt: Date.now() };
    state.users.push(u);
    const t = token();
    state.sessions[t] = { u: u.id, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 };
    save();
    res.json({ token: t, user: publicUser(u) });
  } catch (e) { res.status(500).json({ error: 'Signup failed — try again.' }); }
});

app.post('/api/auth/signin', (req, res) => {
  try {
    if (!rateLimit('si:' + req.ip, 15, 10 * 60000)) return res.status(429).json({ error: 'Too many sign-in attempts — wait a few minutes and try again.' });
    const { identifier, password } = req.body || {};
    const u = identifier && findUser(identifier);
    if (!u) return res.status(404).json({ error: 'No account found with that email/phone — please sign up first.' });
    if (!hashEq(password || '', u.salt, u.hash)) return res.status(401).json({ error: 'Incorrect password.' });
    const t = token();
    state.sessions[t] = { u: u.id, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 };
    save();
    res.json({ token: t, user: publicUser(u) });
  } catch (e) { res.status(500).json({ error: 'Sign-in failed — try again.' }); }
});

// One-tap owner preview entry — only while PREVIEW mode is on.
// Front door for the owner: NO password, NO paywall, straight into the scanner.
app.post('/api/preview/enter', (req, res) => {
  if (!PREVIEW) return res.status(403).json({ error: 'Preview mode is off.' });
  const owner = state.users.find(u => u.owner);
  if (!owner) return res.status(500).json({ error: 'No owner account seeded.' });
  const t = token();
  state.sessions[t] = { u: owner.id, exp: Date.now() + 1000 * 60 * 60 * 24 * 7 };
  save();
  res.json({ token: t, user: publicUser(owner), preview: true });
});

app.get('/api/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));
app.post('/api/auth/signout', auth, (req, res) => { delete state.sessions[req.token]; save(); res.json({ ok: true }); });

// ---------------- config / whatsapp ----------------
app.get('/api/config', (req, res) => res.json({
  whatsappNumber: '0' + WHATSAPP.slice(2), whatsappIntl: WHATSAPP,
  whatsappLink: `https://wa.me/${WHATSAPP}?text=${encodeURIComponent('Hi Sonic.Chart.Scanner support, I need help with my account.')}`,
  priceWeek: PRICE_WEEK, name: 'Sonic.Chart.Scanner', preview: PREVIEW,
  billing: { paystack: paystackReady(), eft: true },
}));

// Shared week activation — used by Paystack verify/webhook and owner manual grants (EFT).
// IDEMPOTENT: the same Paystack reference can never add time twice (verify + webhook both fire).
function activateWeek(uid, method, ref, days) {
  const cur = state.subs[uid];
  if (method === 'paystack' && ref && cur && (cur.history || []).some(h => h.ref === ref))
    return cur; // already credited for this exact payment — no double activation
  const from = cur && cur.activeUntil > Date.now() ? cur.activeUntil : Date.now();
  state.subs[uid] = { plan: 'WEEKLY', amount: PRICE_WEEK, currency: 'ZAR',
    activeUntil: from + (days || 7) * 86400000, method, lastRenew: Date.now(),
    history: [((cur && cur.history) || []), { at: Date.now(), ref: ref || '' }].flat() };
  save();
  return state.subs[uid];
}

// Renewal charges via a Paystack *plan* may not carry our metadata — fall back to the customer email
// (either the user's real email, or the synthetic sonic+<uid>@… address we mint for phone users).
function resolvePaystackUser(data) {
  const muid = data.metadata && data.metadata.user_id;
  if (muid && state.users.some(x => x.id === muid)) return muid;
  const email = ((data.customer && data.customer.email) || '').toLowerCase();
  const m = email.match(/^sonic\+([a-f0-9]{12,24})@sonicchartscanner\.co\.za$/);
  if (m && state.users.some(x => x.id === m[1])) return m[1];
  const byEmail = state.users.find(x => x.kind === 'email' && x.identifier === email);
  if (byEmail) return byEmail.id;
  return null;
}

// ---------------- subscription (Paystack — card / instant EFT, weekly recurring) ----------------
// NOTE: demo/test activation has been removed. Every unlock now requires real money
// (Paystack checkout) or a manual owner grant after an EFT payment.
app.post('/api/subscribe/paystack', auth, async (req, res) => {
  if (!paystackReady())
    return res.status(503).json({ error: 'Card payments are still being activated — please use the EFT + WhatsApp option below, it takes minutes.' });
  try {
    const u = req.user;
    const host = req.protocol + '://' + req.get('host');
    const email = u.kind === 'email' ? u.identifier : `sonic+${u.id}@sonicchartscanner.co.za`; // Paystack needs an email even for phone accounts
    const body = { email, amount: PRICE_WEEK * 100, currency: 'ZAR',
      plan: PAYSTACK.plan, callback_url: host + '/?paid=paystack',
      metadata: { user_id: u.id, product: 'Sonic.Chart.Scanner weekly access' } };
    const r = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + PAYSTACK.secret, 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.status || !j.data) return res.status(502).json({ error: 'Paystack error: ' + (j.message || 'could not start payment') });
    res.json({ url: j.data.authorization_url, reference: j.data.reference });
  } catch (e) { res.status(502).json({ error: 'Could not reach Paystack — check connection and keys.' }); }
});

// User returns from Paystack here (frontend calls this with the reference) — instant activation.
app.get('/api/paystack/verify', auth, async (req, res) => {
  if (!paystackReady()) return res.status(503).json({ error: 'Paystack is not configured yet.' });
  const ref = String(req.query.reference || '').trim();
  if (!ref) return res.status(400).json({ error: 'Missing payment reference.' });
  try {
    const r = await fetch('https://api.paystack.co/transaction/verify/' + encodeURIComponent(ref), {
      headers: { Authorization: 'Bearer ' + PAYSTACK.secret } });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.status && j.data && j.data.status === 'success') {
      const uid = (j.data.metadata && j.data.metadata.user_id) || req.user.id;
      if (String(uid) !== req.user.id && !req.user.owner)
        return res.status(403).json({ error: 'That payment belongs to a different account.' });
      activateWeek(uid, 'paystack', ref, 7);
      const me = state.users.find(x => x.id === req.user.id);
      return res.json({ ok: true, user: publicUser(me) });
    }
    res.status(402).json({ error: 'Payment not confirmed by Paystack yet — if money left your account, wait a minute and reopen the app.' });
  } catch (e) { res.status(502).json({ error: 'Could not verify with Paystack.' }); }
});

// Paystack server-to-server webhook — covers weekly recurring renewals + dropped browsers.
app.post('/api/paystack/webhook', (req, res) => {
  try {
    if (PAYSTACK.secret) {
      const sig = String(req.headers['x-paystack-signature'] || '');
      const mac = crypto.createHmac('sha512', PAYSTACK.secret).update(req.rawBody || Buffer.from('')).digest('hex');
      if (mac !== sig) { console.warn('Paystack webhook: bad signature'); return res.status(401).send('bad signature'); }
    }
    const ev = req.body || {};
    if (ev.event === 'charge.success' && ev.data) {
      const uid = resolvePaystackUser(ev.data);
      if (uid) activateWeek(uid, 'paystack', ev.data.reference || '', 7);
      else console.warn('Paystack webhook: charge.success with unknown user', ev.data.reference);
    }
  } catch (e) { /* acknowledge anyway so Paystack doesn't retry-loop */ }
  res.status(200).send('ok');
});

// ---------------- reviews ----------------
app.get('/api/reviews', (req, res) => {
  const list = state.reviews.slice(-40).reverse();
  const avg = state.reviews.length ? (state.reviews.reduce((s, r) => s + r.rating, 0) / state.reviews.length) : 0;
  res.json({ reviews: list, avg: +avg.toFixed(1), count: state.reviews.length });
});
app.post('/api/reviews', auth, (req, res) => {
  const rating = Math.max(1, Math.min(5, Math.round(Number((req.body || {}).rating) || 0)));
  const text = String((req.body || {}).text || '').trim();
  if (!rating) return res.status(400).json({ error: 'Please choose a star rating.' });
  if (text.length < 4) return res.status(400).json({ error: 'Please write a few words about your experience.' });
  if (text.length > 400) return res.status(400).json({ error: 'Review is too long (max 400 characters).' });
  const recent = state.reviews.filter(r => r.userId === req.user.id && Date.now() - r.createdAt < 86400000);
  if (recent.length >= 2) return res.status(429).json({ error: 'Easy 😄 — max 2 reviews per day. Come back tomorrow!' });
  state.reviews.push({ id: id(), userId: req.user.id, name: req.user.name, rating, text, createdAt: Date.now(), approved: true });
  save();
  res.json({ ok: true });
});

// ---------------- trade journal ----------------
// Log a signal as TAKEN or SKIPPED, then close open trades as WIN / LOSS / BE.
app.get('/api/journal', auth, requireSub, (req, res) => {
  const mine = state.journal.filter(j => j.userId === req.user.id).sort((a, b) => b.at - a.at);
  const taken = mine.filter(j => j.taken);
  const closed = taken.filter(j => j.outcome && j.outcome !== 'OPEN');
  const wins = closed.filter(j => j.outcome === 'WIN').length;
  const losses = closed.filter(j => j.outcome === 'LOSS').length;
  const bes = closed.filter(j => j.outcome === 'BE').length;
  const winRate = closed.length ? Math.round(wins / (wins + losses || 1) * 100) : 0;
  // per-symbol leaderboard for the user
  const bySym = {};
  for (const j of closed) {
    const s = j.snapshot.symbol;
    bySym[s] = bySym[s] || { w: 0, l: 0 };
    if (j.outcome === 'WIN') bySym[s].w++; else if (j.outcome === 'LOSS') bySym[s].l++;
  }
  res.json({ entries: mine.slice(0, 100),
    stats: { logged: mine.length, taken: taken.length, skipped: mine.length - taken.length,
             open: taken.length - closed.length, wins, losses, bes, winRate, bySym } });
});

app.post('/api/journal', auth, requireSub, (req, res) => {
  const b = req.body || {};
  if (!b.snapshot || !b.snapshot.symbol) return res.status(400).json({ error: 'Scan a market first, then log it.' });
  if (state.journal.filter(j => j.userId === req.user.id).length >= 500)
    return res.status(400).json({ error: 'Journal is full (500 entries) — delete old ones first.' });
  const entry = { id: id(), userId: req.user.id, at: Date.now(),
    snapshot: { symbol: String(b.snapshot.symbol).slice(0, 12), name: String(b.snapshot.name || '').slice(0, 30),
      tf: String(b.snapshot.tf || '').slice(0, 4), direction: String(b.snapshot.direction || 'NEUTRAL'),
      confidence: Math.round(Number(b.snapshot.confidence) || 0), entry: b.snapshot.entry ?? null,
      sl: b.snapshot.sl ?? null, tps: Array.isArray(b.snapshot.tps) ? b.snapshot.tps.slice(0, 3) : [], dp: b.snapshot.dp },
    taken: b.taken === true, outcome: b.taken === true ? 'OPEN' : 'SKIPPED', closedAt: null, note: '' };
  state.journal.push(entry); save();
  res.json({ ok: true, entry });
});

app.post('/api/journal/:jid/close', auth, (req, res) => {
  const j = state.journal.find(x => x.id === req.params.jid && x.userId === req.user.id);
  if (!j) return res.status(404).json({ error: 'Journal entry not found.' });
  if (!j.taken) return res.status(400).json({ error: 'Only taken trades can be closed.' });
  const out = String((req.body || {}).outcome || '').toUpperCase();
  if (!['WIN', 'LOSS', 'BE'].includes(out)) return res.status(400).json({ error: 'Outcome must be WIN, LOSS or BE.' });
  j.outcome = out; j.closedAt = Date.now();
  j.note = String((req.body || {}).note || '').slice(0, 140);
  const tpHit = (req.body || {}).tp;
  if (tpHit && j.snapshot.tps.includes(tpHit)) j.tpHit = tpHit;
  save();
  res.json({ ok: true });
});

app.delete('/api/journal/:jid', auth, (req, res) => {
  const ix = state.journal.findIndex(x => x.id === req.params.jid && x.userId === req.user.id);
  if (ix < 0) return res.status(404).json({ error: 'Not found.' });
  state.journal.splice(ix, 1); save();
  res.json({ ok: true });
});

// ---------------- journal exports (tax season: Excel + PDF) ----------------
function journalData(uid) {
  const mine = state.journal.filter(j => j.userId === uid).sort((a, b) => a.at - b.at);
  const taken = mine.filter(j => j.taken);
  const closed = taken.filter(j => !['OPEN', null].includes(j.outcome));
  const wins = closed.filter(j => j.outcome === 'WIN').length;
  const losses = closed.filter(j => j.outcome === 'LOSS').length;
  return { mine, stats: { logged: mine.length, taken: taken.length, skipped: mine.length - taken.length,
    wins, losses, bes: closed.length - wins - losses,
    winRate: (wins + losses) ? Math.round(wins / (wins + losses) * 100) : 0 } };
}
const fmtDT = ts => new Date(ts).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' });

app.get('/api/journal/export.xlsx', auth, requireSub, async (req, res) => {
  try {
    const { mine, stats } = journalData(req.user.id);
    if (!mine.length) return res.status(400).json({ error: 'No journal entries to export yet.' });
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Sonic.Chart.Scanner';

    const ws = wb.addWorksheet('Trading Journal');
    ws.columns = [
      { header: 'Date (SAST)', key: 'date', width: 18 }, { header: 'Market', key: 'sym', width: 12 },
      { header: 'TF', key: 'tf', width: 6 }, { header: 'Direction', key: 'dir', width: 10 },
      { header: 'Confidence %', key: 'conf', width: 12 }, { header: 'Action', key: 'act', width: 12 },
      { header: 'Entry', key: 'entry', width: 12 }, { header: 'Stop-Loss', key: 'sl', width: 12 },
      { header: 'TP1', key: 'tp1', width: 12 }, { header: 'TP2', key: 'tp2', width: 12 }, { header: 'TP3', key: 'tp3', width: 12 },
      { header: 'Outcome', key: 'out', width: 10 }, { header: 'Closed (SAST)', key: 'closed', width: 18 }, { header: 'Note', key: 'note', width: 24 },
    ];
    mine.forEach(j => {
      const s = j.snapshot;
      ws.addRow({ date: fmtDT(j.at), sym: s.symbol, tf: (s.tf || '').toUpperCase(), dir: s.direction, conf: s.confidence,
        act: j.taken ? 'TAKEN' : 'SKIPPED', entry: s.entry, sl: s.sl, tp1: s.tps[0] ?? '', tp2: s.tps[1] ?? '', tp3: s.tps[2] ?? '',
        out: j.taken ? j.outcome : '—', closed: j.closedAt ? fmtDT(j.closedAt) : '', note: j.note || '' });
    });
    ws.getRow(1).font = { bold: true, color: { argb: 'FF00E5FF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D1128' } };
    // colour outcomes
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const c = row.getCell(11);
      const v = String(c.value || '');
      c.font = { bold: true, color: { argb: v === 'WIN' ? 'FF19FFA2' : v === 'LOSS' ? 'FFFF4D6D' : 'FF8B93C9' } };
    });

    const sum = wb.addWorksheet('Summary');
    sum.columns = [{ width: 30 }, { width: 16 }];
    [['Sonic.Chart.Scanner — Trading Journal Summary'], ['Account', req.user.name],
     ['Exported', fmtDT(Date.now())], [],
     ['Signals logged', stats.logged], ['Trades taken', stats.taken], ['Signals skipped', stats.skipped],
     ['Wins', stats.wins], ['Losses', stats.losses], ['Break-even', stats.bes], ['Win rate %', stats.winRate + '%'],
     [], ['Disclaimer: this record is for your personal tracking and tax review. It is not a broker statement or financial advice.']]
      .forEach((r, i) => { const row = sum.addRow(r); if (!i || i === 4) row.font = { bold: true }; });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="sonic-journal-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: 'Excel export failed.' }); }
});

app.get('/api/journal/export.pdf', auth, requireSub, async (req, res) => {
  try {
    const { mine, stats } = journalData(req.user.id);
    if (!mine.length) return res.status(400).json({ error: 'No journal entries to export yet.' });
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ margin: 40, size: 'A4', layout: 'landscape' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="sonic-journal-${new Date().toISOString().slice(0, 10)}.pdf"`);
    doc.pipe(res);

    doc.fontSize(20).fillColor('#00b8cc').text('SONIC.CHART.SCANNER', { continued: false });
    doc.fontSize(11).fillColor('#333').text(`Trading Journal — ${req.user.name}`);
    doc.fontSize(9).fillColor('#666').text(`Exported ${fmtDT(Date.now())} SAST`);
    doc.moveDown(0.5);
    doc.fontSize(11).fillColor('#000').text(`Logged ${stats.logged}  ·  Taken ${stats.taken}  ·  Skipped ${stats.skipped}  ·  Wins ${stats.wins}  ·  Losses ${stats.losses}  ·  BE ${stats.bes}  ·  Win rate ${stats.winRate}%`);
    doc.moveDown(0.8);

    const cols = [['Date', 82], ['Market', 56], ['TF', 26], ['Dir', 42], ['Conf', 32], ['Action', 48], ['Entry', 62], ['SL', 62], ['TP1', 62], ['TP2', 62], ['TP3', 62], ['Outcome', 52], ['Closed', 82]];
    const x0 = doc.x; let y = doc.y;
    const header = () => {
      cols.reduce((x, [t, w]) => { doc.fontSize(8).fillColor('#00889a').text(t, x, y, { width: w, continued: false }); return x + w; }, x0);
      y += 14; doc.moveTo(x0, y).lineTo(x0 + cols.reduce((s, c) => s + c[1], 0), y).strokeColor('#00b8cc').lineWidth(0.5).stroke(); y += 4;
    };
    header();
    mine.forEach(j => {
      if (y > 545) { doc.addPage(); y = 50; header(); }
      const s = j.snapshot; let x = x0;
      const row = [fmtDT(j.at).slice(0, 16), s.symbol, (s.tf || '').toUpperCase(), s.direction, s.confidence + '%',
        j.taken ? 'TAKEN' : 'SKIPPED', s.entry ?? '—', s.sl ?? '—', s.tps[0] ?? '—', s.tps[1] ?? '—', s.tps[2] ?? '—',
        j.taken ? j.outcome : '—', j.closedAt ? fmtDT(j.closedAt).slice(0, 16) : ''];
      row.forEach((v, i) => { doc.fontSize(7.5).fillColor(i === 11 ? (v === 'WIN' ? '#0a8a4b' : v === 'LOSS' ? '#c02840' : '#444') : '#222').text(String(v), x, y, { width: cols[i][1], ellipsis: true }); x += cols[i][1]; });
      y += 13;
    });
    doc.moveDown(2);
    doc.fontSize(8).fillColor('#888').text('Personal tracking record generated by Sonic.Chart.Scanner. Not a broker statement. Not financial advice.', x0, y + 8);
    doc.end();
  } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: 'PDF export failed.' }); }
});

// ---------------- auto win/loss tracker ----------------
// Walks live candles since the trade was logged. Conservative rules:
// SL checked first on each candle; any TP touch = WIN (plan moves SL -> entry after TP1).
async function autoTrackJournal() {
  const open = state.journal.filter(j => j.taken && j.outcome === 'OPEN' && j.snapshot && j.snapshot.sl != null);
  if (!open.length) return { checked: 0, closed: 0 };
  let closed = 0;
  for (const j of open) {
    try {
      const s = j.snapshot;
      const payload = await market.getCandles(s.symbol, '15m');
      // evaluate candles since the trade was logged; if the market is closed/weekend
      // (stale feed), fall back to the last 60 bars so the tracker still reflects the chart.
      let candles = payload.candles.filter(c => c.t >= j.at - 15 * 60000);
      if (!candles.length) candles = payload.candles.slice(-60);
      if (!candles.length) continue;
      for (const c of candles) {
        const long = s.direction === 'LONG';
        const slHit = long ? c.l <= s.sl : c.h >= s.sl;
        if (slHit) {
          j.outcome = 'LOSS'; j.closedAt = c.t; j.auto = true;
          j.note = 'Auto-tracked: stop-loss ' + s.sl + ' hit'; closed++; save(); break;
        }
        for (const tp of s.tps || []) {
          if (tp == null) continue;
          const tpHit = long ? c.h >= tp : c.l <= tp;
          if (tpHit) {
            j.outcome = 'WIN'; j.closedAt = c.t; j.auto = true; j.tpHit = tp;
            j.note = 'Auto-tracked: take-profit ' + tp + ' hit'; closed++; save(); break;
          }
        }
        if (j.outcome !== 'OPEN') break;
      }
    } catch (e) { /* per-entry failures are non-fatal */ }
  }
  return { checked: open.length, closed };
}
setInterval(() => { autoTrackJournal().catch(() => {}); }, 60000);       // every minute
setTimeout(() => { autoTrackJournal().catch(() => {}); }, 5000);          // and once at boot
app.post('/api/journal/track-now', auth, async (req, res) => res.json(await autoTrackJournal()));

// ---------------- market data + AI scan ----------------
app.get('/api/symbols', (req, res) => res.json({ symbols: market.SYMBOLS, sessions: market.SESSIONS, killzones: market.KILLZONES, sessionInfo: market.sessionInfo() }));

// ---------------- live economic calendar (FOMC, NFP, CPI, PPI…) ----------------
app.get('/api/news', async (req, res) => {
  try {
    const events = await news.upcoming();
    const high = events.filter(e => e.impact === 'HIGH');
    res.json({ events: events.slice(0, 40), high: high.slice(0, 12),
      nextKey: events.find(e => e.key && e.minutesUntil > 0) || null, at: Date.now() });
  } catch (e) { res.json({ events: [], high: [], nextKey: null, at: Date.now() }); }
});

app.get('/api/candles', auth, requireSub, async (req, res) => {
  try {
    const sym = String(req.query.symbol || 'EURUSD').toUpperCase();
    const tf = String(req.query.tf || '15m');
    if (!market.TF_MAP[tf]) return res.status(400).json({ error: 'Unknown timeframe.' });
    const payload = await market.getCandles(sym, tf);
    payload.candles = payload.candles.slice(-260);
    payload.sessionInfo = market.sessionInfo();
    res.json(payload);
  } catch (e) { res.status(400).json({ error: 'Could not load market data for that symbol.' }); }
});

app.get('/api/scan', auth, requireSub, async (req, res) => {
  try {
    const sym = String(req.query.symbol || 'EURUSD').toUpperCase();
    const tf = String(req.query.tf || '15m');
    const payload = await market.getCandles(sym, tf);
    const out = signals.scan(payload);
    // fuse live news into the signal reasoning
    try {
      const all = await news.upcoming();
      const rel = news.forSymbol(all, payload.symbol);
      if (rel.length) {
        out.news = rel.slice(0, 3);
        const n = rel[0];
        const when = n.minutesUntil <= 0 ? `${Math.abs(n.minutesUntil)} min AGO` : `in ${n.minutesUntil} min`;
        out.reasons.unshift({ side: 'neutral',
          txt: `🗞️ NEWS RISK: ${n.impact}-impact "${n.title}" (${n.currency}) ${when} at ${n.timeSAST} SAST — forecast ${n.forecast} vs previous ${n.previous}. ` +
               (Math.abs(n.minutesUntil) <= 60 ? 'DO NOT open fresh entries 30 min either side of this release — spreads widen, stops get hunted.' :
               'Plan around it: expansion usually follows red-folder data.') });
        if (Math.abs(n.minutesUntil) <= 30 && n.impact === 'HIGH' && out.direction !== 'NEUTRAL') {
          out.confidence = Math.max(30, out.confidence - 15);
          out.summary = '⚠️ NEWS WINDOW ACTIVE — ' + out.summary;
        }
      }
    } catch (e) { /* news is an add-on, never blocks a scan */ }
    res.json(out);
  } catch (e) { res.status(400).json({ error: 'Scan failed for that symbol.' }); }
});

app.get('/api/watchlist', auth, requireSub, async (req, res) => {
  const tf = '15m';
  const top = ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD', 'WTI', 'BTCUSD', 'US30', 'NAS100'];
  const settled = await Promise.allSettled(top.map(async s => {
    const payload = await market.getCandles(s, tf);
    const out = signals.scan(payload);
    return { symbol: out.symbol, price: out.price, direction: out.direction, confidence: out.confidence, rsi: out.rsi, session: out.session.activeSessions };
  }));
  const results = settled.filter(r => r.status === 'fulfilled').map(r => r.value);
  res.json({ at: Date.now(), results });
});

app.get('/api/health', (req, res) => res.json({ ok: true, users: state.users.length, reviews: state.reviews.length, t: Date.now() }));

// ---------------- OWNER ACCOUNT ----------------
// Owner signs in with phone number + password. Bypasses the paywall permanently.
const OWNER_PHONE = process.env.OWNER_PHONE || '+27753958316';   // 075 395 8316
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || 'Zaid2026!';
(function ensureOwner() {
  let u = state.users.find(x => x.owner);
  if (!u) {
    const salt = crypto.randomBytes(8).toString('hex');
    u = { id: id(), name: 'Zaid_Traders (Owner)', identifier: OWNER_PHONE, kind: 'phone',
      salt, hash: hash(OWNER_PASSWORD, salt), createdAt: Date.now(), owner: true };
    state.users.push(u); save();
    console.log('👑 Owner account created:', OWNER_PHONE);
  } else if (u.identifier !== OWNER_PHONE) {
    // migrate the seeded email-based owner to the real phone login
    u.identifier = OWNER_PHONE; u.kind = 'phone'; u.name = 'Zaid_Traders (Owner)';
    u.salt = crypto.randomBytes(8).toString('hex');
    u.hash = hash(OWNER_PASSWORD, u.salt); save();
    console.log('👑 Owner login migrated to phone:', OWNER_PHONE);
  }
})();
app.post('/api/owner/password', auth, (req, res) => {
  if (!req.user.owner) return res.status(403).json({ error: 'Owner only.' });
  const pw = String((req.body || {}).password || '');
  if (pw.length < 6) return res.status(400).json({ error: 'Min 6 characters.' });
  req.user.salt = crypto.randomBytes(8).toString('hex');
  req.user.hash = hash(pw, req.user.salt); save();
  res.json({ ok: true });
});

// ---------------- OWNER CONSOLE (manual client activation — EFT/cash payments) ----------------
app.get('/api/owner/users', auth, (req, res) => {
  if (!req.user.owner) return res.status(403).json({ error: 'Owner only.' });
  const now = Date.now();
  const list = state.users
    .filter(u => !u.owner)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 200)
    .map(u => {
      const s = state.subs[u.id];
      return { id: u.id, name: u.name, identifier: u.identifier, kind: u.kind, createdAt: u.createdAt,
        active: !!(s && s.activeUntil > now), expiresAt: s ? s.activeUntil : null, method: s ? s.method : null,
        trades: state.journal.filter(j => j.userId === u.id).length };
    });
  res.json({ users: list, total: state.users.filter(u => !u.owner).length });
});

// Grant a client X days of access (after they EFT you / pay cash). Default 7 days.
app.post('/api/owner/grant', auth, (req, res) => {
  if (!req.user.owner) return res.status(403).json({ error: 'Owner only.' });
  const days = Math.max(1, Math.min(90, Math.round(Number((req.body || {}).days) || 7)));
  const identifier = String((req.body || {}).identifier || '').trim();
  if (!identifier) return res.status(400).json({ error: 'Enter the client email or phone number.' });
  const u = findUser(identifier);
  if (!u) return res.status(404).json({ error: 'No account with that email/phone — ask the client to sign up on the site first.' });
  if (u.owner) return res.status(400).json({ error: 'That is the owner account — always active.' });
  const sub = activateWeek(u.id, 'manual-eft', 'OWNER-GRANT', days);
  console.log(`👑 Owner granted ${days}d to ${u.identifier}`);
  res.json({ ok: true, user: { name: u.name, identifier: u.identifier }, activeUntil: sub.activeUntil, days });
});

app.post('/api/owner/revoke', auth, (req, res) => {
  if (!req.user.owner) return res.status(403).json({ error: 'Owner only.' });
  const u = findUser(String((req.body || {}).identifier || ''));
  if (!u) return res.status(404).json({ error: 'No account with that email/phone.' });
  if (u.owner) return res.status(400).json({ error: 'Cannot revoke the owner.' });
  const prev = state.subs[u.id];
  state.subs[u.id] = { plan: 'NONE', amount: 0, currency: 'ZAR', activeUntil: 0, method: 'revoked',
    lastRenew: Date.now(), history: [((prev || {}).history || []), { at: Date.now(), ref: 'REVOKED' }].flat() };
  save();
  res.json({ ok: true });
});

// Owner resets a client's forgotten password (they WhatsApp you, you verify it's them, set a new one)
app.post('/api/owner/reset-password', auth, (req, res) => {
  if (!req.user.owner) return res.status(403).json({ error: 'Owner only.' });
  const u = findUser(String((req.body || {}).identifier || ''));
  if (!u) return res.status(404).json({ error: 'No account with that email/phone — client must sign up first.' });
  if (u.owner) return res.status(400).json({ error: 'Use your own password field for the owner account.' });
  const pw = String((req.body || {}).password || '');
  if (pw.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  u.salt = crypto.randomBytes(8).toString('hex');
  u.hash = hash(pw, u.salt);
  // kick out all existing sessions for that user (stolen-token safety)
  for (const t of Object.keys(state.sessions)) if (state.sessions[t].u === u.id) delete state.sessions[t];
  save();
  console.log('👑 Owner reset password for', u.identifier);
  res.json({ ok: true });
});

app.get('*', (req, res) => res.sendFile(path.join(STATIC_DIR, 'index.html')));

app.listen(PORT, '0.0.0.0', () => console.log(`Sonic.Chart.Scanner listening on :${PORT}`));
