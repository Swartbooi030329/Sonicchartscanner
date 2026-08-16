/* Sonic.Chart.Scanner — frontend app (vanilla JS, mobile-friendly) */
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
let TOKEN = localStorage.getItem('sonic_token') || '';
let USER = null, CONFIG = null, SYMBOLS = [], CURRENT = { symbol: 'EURUSD', tf: '15m' };
let LAST_PAYLOAD = null, LAST_SCAN = null, starRating = 5;

async function api(path, opts = {}) {
  opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (TOKEN) opts.headers.Authorization = 'Bearer ' + TOKEN;
  const res = await fetch(path, opts);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(j.error || 'Request failed'); e.status = res.status; e.code = j.code; throw e; }
  return j;
}
function toast(msg, err) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  setTimeout(() => t.classList.add('hidden'), 3200);
}
const fmt = (n, dp = 2) => Number(n).toLocaleString('en-ZA', { minimumFractionDigits: dp, maximumFractionDigits: dp });

/* ---------------- boot ---------------- */
(async function boot() {
  $('#year').textContent = new Date().getFullYear();
  // PWA: register service worker for installability
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault(); deferredInstall = e;
    $('#btnInstall') && $('#btnInstall').classList.remove('hidden');
  });
  window.installSonic = async () => {
    if (deferredInstall) { deferredInstall.prompt(); deferredInstall = null; return; }
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    toast(ios
      ? 'iPhone/iPad: tap Share (□↑) then "Add to Home Screen" 📲'
      : 'Browser menu (⋮) → "Install app" or "Add to Home Screen" 📲');
  };
  try {
    CONFIG = await api('/api/config');
    const wa = CONFIG.whatsappLink;
    ['navSupport', 'navSupportM', 'btnHeroWhats', 'footWhats', 'waFab'].forEach(i => { const el = $('#' + i); if (el) el.href = wa; });
    $('#waNumber').textContent = CONFIG.whatsappNumber.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3');
    $('#waInPrice').textContent = $('#waNumber').textContent;
    syncEftLink();
  } catch (e) { /* offline tolerable */ }

  buildTicker();
  renderSessionCards();
  setInterval(renderSessionCards, 30000);
  loadNews();
  setInterval(loadNews, 60000);
  loadReviews();
  animateCounters();
  bindUI();
  if (TOKEN) { try { const me = await api('/api/me'); setUser(me.user); } catch (e) { localStorage.removeItem('sonic_token'); TOKEN = ''; } }
  const q = new URLSearchParams(location.search);
  // returning from Paystack checkout → confirm & activate
  const ref = q.get('reference') || q.get('trxref');
  if (ref) verifyPaystackReturn(ref);
})();

// EFT option: builds the WhatsApp message with the client's account details prefilled
function syncEftLink() {
  const el = $('#btnEft'); if (!el || !CONFIG) return;
  const who = USER ? `My account is: ${USER.identifier} (${USER.name}).` : 'I still need to create my account.';
  const text = `Hi Zaid_Traders 👋 I want weekly access to Sonic.Chart.Scanner (R200) and I'd like to pay by EFT / bank transfer. ${who} Please send me the banking details.`;
  el.href = `https://wa.me/${CONFIG.whatsappIntl}?text=${encodeURIComponent(text)}`;
}

function setUser(u) {
  USER = u;
  $('#whoBox').textContent = '👤 ' + u.name.split(' ')[0];
  $('#whoBox').classList.remove('hidden');
  $('#btnSignIn').classList.add('hidden');
  $('#btnSignOut').classList.remove('hidden');
  syncEftLink();
}
function clearUser() {
  USER = null; TOKEN = ''; localStorage.removeItem('sonic_token');
  $('#whoBox').classList.add('hidden'); $('#btnSignIn').classList.remove('hidden'); $('#btnSignOut').classList.add('hidden');
  closeDash();
}

/* ---------------- UI bindings ---------------- */
function bindUI() {
  const show = id => $(id).classList.remove('hidden');
  const hide = id => $(id).classList.add('hidden');
  $$('.modal-x').forEach(b => b.onclick = () => b.closest('.modal').classList.add('hidden'));
  $$('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) m.classList.add('hidden'); }));

  $('#hamburger').onclick = () => $('#mobileMenu').classList.toggle('hidden');
  $$('#mobileMenu a').forEach(a => a.onclick = () => $('#mobileMenu').classList.add('hidden'));
  $('#btnSignIn').onclick = () => { show('#authModal'); switchTab('in'); };
  $('#tabUp').onclick = () => switchTab('up');
  $('#tabIn').onclick = () => switchTab('in');
  $('#btnSignOut').onclick = async () => { try { await api('/api/auth/signout', { method: 'POST' }); } catch (e) {} clearUser(); toast('Signed out.'); };

  $('#btnOpenApp').onclick = openDash;
  $('#btnHeroStart').onclick = openDash;

  $('#btnSignUp').onclick = doSignUp;
  $('#btnDoSignIn').onclick = doSignIn;

  $('#btnPaystack').onclick = payWithPaystack;
  $('#btnOcGrant').onclick = ownerGrant;
  $('#ocDays').addEventListener('keydown', e => { if (e.key === 'Enter') ownerGrant(); });
  $('#ocId').addEventListener('keydown', e => { if (e.key === 'Enter') ownerGrant(); });

  $('#btnBackHome').onclick = closeDash;
  $('#btnScan').onclick = runScan;
  $('#btnRefreshChart').onclick = () => { loadChart(); toast('↻ Refreshing live prices…'); };
  $('#btnCopyPlan').onclick = copyTradePlan;
  $('#btnOcReset').onclick = ownerResetPassword;
  $('#btnTaken').onclick = () => logSignal(true);
  $('#btnSkipped').onclick = () => logSignal(false);
  $('#btnJournal').onclick = openJournal;

  // star picker
  const paint = n => { $('#starPicker').textContent = '★'.repeat(n) + '☆'.repeat(5 - n); starRating = n; };
  $('#starPicker').addEventListener('click', e => {
    const r = $('#starPicker').getBoundingClientRect();
    paint(Math.max(1, Math.min(5, Math.ceil((e.clientX - r.left) / (r.width / 5)))));
  });
  paint(5);
  $('#btnReview').onclick = postReview;

  window.addEventListener('resize', () => { if (!$('#dash').classList.contains('hidden')) drawChart(); });
}
function switchTab(which) {
  $('#tabUp').classList.toggle('active', which === 'up');
  $('#tabIn').classList.toggle('active', which === 'in');
  $('#paneUp').classList.toggle('hidden', which !== 'up');
  $('#paneIn').classList.toggle('hidden', which === 'up');
  $('#authMsg').textContent = '';
}
function msg(el, text, ok) { const m = $(el); m.textContent = text; m.className = 'form-msg ' + (ok ? 'ok' : 'err'); }

/* ---------------- auth ---------------- */
async function doSignUp() {
  try {
    const j = await api('/api/auth/signup', { method: 'POST', body: JSON.stringify({ name: $('#suName').value, identifier: $('#suId').value, password: $('#suPw').value }) });
    TOKEN = j.token; localStorage.setItem('sonic_token', TOKEN); setUser(j.user);
    $('#authModal').classList.add('hidden');
    toast('Welcome to Sonic, ' + j.user.name.split(' ')[0] + ' ⚡');
    setTimeout(() => {
      const open = CONFIG && CONFIG.preview;
      if (!j.user.subscription.active && !open) $('#payModal').classList.remove('hidden'); else openDash();
    }, 500);
  } catch (e) { msg('#authMsg', e.message, false); }
}
async function doSignIn() {
  try {
    const j = await api('/api/auth/signin', { method: 'POST', body: JSON.stringify({ identifier: $('#siId').value, password: $('#siPw').value }) });
    TOKEN = j.token; localStorage.setItem('sonic_token', TOKEN); setUser(j.user);
    $('#authModal').classList.add('hidden');
    toast('Welcome back, ' + j.user.name.split(' ')[0] + ' ⚡');
    setTimeout(() => {
      const open = CONFIG && CONFIG.preview;
      if (!j.user.subscription.active && !open) $('#payModal').classList.remove('hidden'); else openDash();
    }, 400);
  } catch (e) { msg('#authMsg', e.message, false); }
}

/* ---------------- payments (Paystack + manual EFT) ---------------- */
async function payWithPaystack() {
  if (!USER) { $('#payModal').classList.add('hidden'); $('#authModal').classList.remove('hidden'); switchTab('up'); return; }
  msg('#payMsg', 'Connecting to Paystack… please wait.', true);
  try {
    const j = await api('/api/subscribe/paystack', { method: 'POST' });
    msg('#payMsg', 'Opening secure checkout — pay by card or instant EFT.', true);
    setTimeout(() => { location.href = j.url; }, 800);
  } catch (e) { msg('#payMsg', e.message, false); }
}
// user lands back from Paystack with ?paid=paystack&reference=XXX
async function verifyPaystackReturn(ref, attempt = 0) {
  try {
    if (!TOKEN) { $('#authModal').classList.remove('hidden'); switchTab('in'); toast('Sign in to confirm your payment.'); return; }
    if (!USER) { try { const me = await api('/api/me'); setUser(me.user); } catch (e) { $('#authModal').classList.remove('hidden'); switchTab('in'); return; } }
    toast('⏳ Confirming your payment with Paystack…');
    const j = await api('/api/paystack/verify?reference=' + encodeURIComponent(ref));
    setUser(j.user);
    history.replaceState(null, '', '/');
    toast('✅ PAYMENT CONFIRMED — your week is ACTIVE! Happy trading 🚀');
    openDash();
  } catch (e) {
    if (attempt < 2) return setTimeout(() => verifyPaystackReturn(ref, attempt + 1), 4000);
    toast((e.message || 'Payment not confirmed yet') + ' — WhatsApp 075 395 8316 if money left your account.', true);
  }
}

/* ---------------- owner console (manual EFT activations) ---------------- */
async function ownerGrant() {
  const idf = $('#ocId').value.trim(), days = Number($('#ocDays').value) || 7;
  if (!idf) { msg('#ocMsg', 'Enter the client email or phone number.', false); return; }
  msg('#ocMsg', 'Activating…', true);
  try {
    const j = await api('/api/owner/grant', { method: 'POST', body: JSON.stringify({ identifier: idf, days }) });
    msg('#ocMsg', `✅ ${j.user.name} is ACTIVE for ${j.days} day(s) — tell them to sign in & open the scanner.`, true);
    $('#ocId').value = ''; loadOwnerUsers();
  } catch (e) { msg('#ocMsg', e.message, false); }
}
async function loadOwnerUsers() {
  if (!USER || !USER.owner) return;
  try {
    const j = await api('/api/owner/users');
    $('#ocList').innerHTML = j.users.length ? j.users.slice(0, 12).map(u => {
      const idEsc = escapeHtml(u.identifier);
      return `<div class="oc-item">
        <div><b>${escapeHtml(u.name)}</b><br><span class="tiny dim">${idEsc}</span></div>
        <div class="tiny ${u.active ? 'ok' : 'dim'}">${u.active ? '✅' : '—'}</div>
        <button class="j-btn" data-oc-act="${idEsc}" title="Add 7 days">+7d</button>
        ${u.active ? `<button class="j-btn loss" data-oc-rev="${idEsc}">Revoke</button>` : ''}
      </div>`;
    }).join('') : '<div class="tiny dim">No clients signed up yet.</div>';
    $$('#ocList [data-oc-act]').forEach(b => b.onclick = () => { $('#ocId').value = b.dataset.ocAct; $('#ocDays').value = 7; ownerGrant(); });
    $$('#ocList [data-oc-rev]').forEach(b => b.onclick = async () => {
      try { await api('/api/owner/revoke', { method: 'POST', body: JSON.stringify({ identifier: b.dataset.ocRev }) }); toast('Access revoked.'); loadOwnerUsers(); }
      catch (e) { toast(e.message, true); }
    });
  } catch (e) { /* silent */ }
}

/* ---------------- dashboard ---------------- */
async function openDash() {
  if (!USER) {
    if (TOKEN) {
      try { const me = await api('/api/me'); setUser(me.user); }
      catch (e) { clearUser(); }
    }
    // Preview mode: one tap and you're in — skip auth + paywall entirely
    if (!USER) {
      try {
        const j = await api('/api/preview/enter', { method: 'POST' });
        TOKEN = j.token; localStorage.setItem('sonic_token', TOKEN); setUser(j.user);
        toast('👑 Owner preview — full scanner access');
      } catch (e) {
        $('#authModal').classList.remove('hidden'); switchTab('up'); return;
      }
    }
  }
  if (!USER.subscription.active && !(CONFIG && CONFIG.preview)) { $('#payModal').classList.remove('hidden'); return; }
  $('#dash').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  if (USER.owner) {
    $('#subBadge').textContent = '👑 OWNER ACCESS';
    $('#subBadge').style.color = 'var(--gold)';
    $('#subBadge').style.borderColor = 'var(--gold)';
    $('#ownerWrap').classList.remove('hidden');
    loadOwnerUsers();
  } else {
    const d = new Date(USER.subscription.expiresAt);
    $('#subBadge').textContent = 'ACTIVE · expires ' + d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
  }
  if (!SYMBOLS.length) await loadSymbols();
  renderTimeframes(); renderSymList(); renderStrip();
  if (!window.__stripInt) window.__stripInt = setInterval(renderStrip, 30000);
  await loadChart(); refreshWatchlist(); refreshJournalMini();
  if (!window.__jInt) window.__jInt = setInterval(refreshJournalMini, 60000); // auto-track results trickle in here
}
function closeDash() { $('#dash').classList.add('hidden'); document.body.style.overflow = ''; }

async function loadSymbols() {
  const j = await api('/api/symbols');
  SYMBOLS = j.symbols;
}
function renderTimeframes() {
  const tfs = ['1m', '2m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1wk'];
  $('#tfRow').innerHTML = tfs.map(t => `<button class="tf-btn ${t === CURRENT.tf ? 'active' : ''}" data-tf="${t}">${t.toUpperCase()}</button>`).join('');
  $$('#tfRow .tf-btn').forEach(b => b.onclick = () => { CURRENT.tf = b.dataset.tf; renderTimeframes(); loadChart(); });
}
function renderSymList() {
  $('#symList').innerHTML = SYMBOLS.map(s =>
    `<li data-s="${s.id}" class="${s.id === CURRENT.symbol ? 'active' : ''}"><span>${s.name}</span><small>${s.cat}</small></li>`).join('');
  $$('#symList li').forEach(li => li.onclick = () => { CURRENT.symbol = li.dataset.s; renderSymList(); loadChart(); });
}
function renderStrip() {
  api('/api/symbols').then(j => {
    const act = j.sessionInfo.activeSessions, kz = j.sessionInfo.killzone;
    $('#sessStrip').innerHTML = j.sessions.map(s =>
      `<span class="sess-pill ${act.includes(s.id) ? 'on' : ''}">${s.name.replace(' Session', '').toUpperCase()}</span>`).join('') +
      (kz ? `<span class="sess-pill on" style="border-color:var(--gold);color:var(--gold)">⚡ KILL ZONE</span>` : '');
  }).catch(() => {});
}
async function refreshWatchlist() {
  try {
    const j = await api('/api/watchlist');
    $('#watchList').innerHTML = j.results.map(r =>
      `<li data-s="${r.symbol.id}"><span><b>${r.symbol.id}</b> <span class="dim">${fmt(r.price, r.symbol.dp)}</span></span>
       <span class="w-dir ${r.direction}">${r.direction}</span></li>`).join('');
    $$('#watchList li[data-s]').forEach(li => li.onclick = () => { CURRENT.symbol = li.dataset.s; renderSymList(); loadChart(); });
  } catch (e) { $('#watchList').innerHTML = '<li class="tiny dim">Watchlist unavailable</li>'; }
}

/* ---------------- chart ---------------- */
async function loadChart() {
  const sym = SYMBOLS.find(s => s.id === CURRENT.symbol);
  $('#chSym').textContent = sym ? sym.name : CURRENT.symbol;
  $('#chCat').textContent = (sym ? sym.cat : '') + ' · ' + CURRENT.tf.toUpperCase();
  $('#chartLoad').classList.remove('hidden');
  LAST_SCAN = null;
  $('#trackRow').classList.add('hidden'); // stale signal — must re-scan before logging
  try {
    const j = await api(`/api/candles?symbol=${CURRENT.symbol}&tf=${CURRENT.tf}`);
    LAST_PAYLOAD = j;
    $('#chSrc').innerHTML = j.source === 'live'
      ? '<span style="color:var(--grn)">● LIVE DATA</span>'
      : '<span style="color:var(--gold)">● OFFLINE MODE (reconnecting)</span>';
    drawChart();
  } catch (e) {
    if (e.code === 'SUB_REQUIRED') { closeDash(); $('#payModal').classList.remove('hidden'); }
    else toast(e.message, true);
  } finally { $('#chartLoad').classList.add('hidden'); }
}

function drawChart() {
  const cv = $('#chart'); if (!cv || !LAST_PAYLOAD) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  const candles = LAST_PAYLOAD.candles.slice(-110);
  const sym = LAST_PAYLOAD.symbol;
  const padR = 74, padL = 8, padT = 14, padB = 22;
  const cw = (W - padL - padR) / candles.length;

  let lo = Math.min(...candles.map(c => c.l)), hi = Math.max(...candles.map(c => c.h));
  // include pending/scan levels in range
  const linesAll = [];
  if (LAST_SCAN) {
    if (LAST_SCAN.plan) { linesAll.push(LAST_SCAN.plan.entry, LAST_SCAN.plan.stopLoss, ...LAST_SCAN.plan.takeProfits.map(t => t.price)); }
    LAST_SCAN.pending.forEach(p => linesAll.push(p.price));
  }
  linesAll.forEach(v => { lo = Math.min(lo, v); hi = Math.max(hi, v); });
  const range = (hi - lo) || 1;
  const y = v => padT + (hi - v) / range * (H - padT - padB);
  const x = i => padL + i * cw;

  // bg + grid
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(30,37,80,.6)'; ctx.fillStyle = '#8b93c9'; ctx.font = '10px monospace'; ctx.textAlign = 'left';
  for (let g = 0; g <= 5; g++) {
    const v = lo + range * g / 5, yy = y(v);
    ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR + 6, yy); ctx.stroke();
    ctx.fillText(fmt(v, sym.dp), W - padR + 10, yy + 3);
  }
  // session shading (last candles batch) — simple: mark killzone hours on x-axis
  ctx.fillStyle = '#8b93c9'; ctx.textAlign = 'center';
  candles.forEach((c, i) => {
    if (i % Math.ceil(candles.length / 8) === 0) {
      const d = new Date(c.t);
      ctx.fillText(d.toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', ''), x(i) + cw / 2, H - 6);
    }
  });
  // candles
  candles.forEach((c, i) => {
    const up = c.c >= c.o, col = up ? '#19ffa2' : '#ff4d6d';
    ctx.strokeStyle = col; ctx.fillStyle = col;
    ctx.beginPath(); ctx.moveTo(x(i) + cw / 2, y(c.h)); ctx.lineTo(x(i) + cw / 2, y(c.l)); ctx.stroke();
    const bh = Math.max(1.6, Math.abs(y(c.o) - y(c.c)));
    ctx.globalAlpha = up ? .9 : .9;
    ctx.fillRect(x(i) + cw * .16, Math.min(y(c.o), y(c.c)), cw * .68, bh);
    ctx.globalAlpha = 1;
  });
  // last price marker
  const last = candles[candles.length - 1];
  ctx.strokeStyle = '#00e5ff'; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(padL, y(last.c)); ctx.lineTo(W - padR + 6, y(last.c)); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = '#00e5ff'; ctx.textAlign = 'left';
  ctx.fillText('▸ ' + fmt(last.c, sym.dp), W - padR + 10, y(last.c) - 5);

  // signal overlays
  const hline = (v, col, label) => {
    if (v < lo - range * .1 || v > hi + range * .1) return;
    ctx.strokeStyle = col; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(padL, y(v)); ctx.lineTo(W - padR + 6, y(v)); ctx.stroke();
    ctx.setLineDash([]); ctx.lineWidth = 1;
    ctx.fillStyle = col; ctx.font = 'bold 10px monospace';
    ctx.fillText(label, padL + 6, y(v) - 4);
  };
  if (LAST_SCAN) {
    if (LAST_SCAN.plan) {
      hline(LAST_SCAN.plan.entry, '#ffd166', 'ENTRY');
      hline(LAST_SCAN.plan.stopLoss, '#ff4d6d', 'SL');
      LAST_SCAN.plan.takeProfits.forEach(tp => hline(tp.price, '#19ffa2', tp.label));
    }
    LAST_SCAN.pending.forEach((p, ix) => {
      const cols = { 'BUY LIMIT': '#7c5cff', 'SELL LIMIT': '#ff3df0', 'BUY STOP': '#00e5ff', 'SELL STOP': '#ff9e3d' };
      hline(p.price, cols[p.type] || '#fff', p.type);
    });
  }
  ctx.textAlign = 'start';
}

/* ---------------- scan ---------------- */
// Tiny success chime (WebAudio, no files) — traders hear the scan land
let __ac = null;
function chime(freqs = [660, 880, 1100]) {
  try {
    __ac = __ac || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = __ac.currentTime;
    freqs.forEach((f, i) => {
      const o = __ac.createOscillator(), g = __ac.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.12, t0 + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.09 + 0.28);
      o.connect(g); g.connect(__ac.destination);
      o.start(t0 + i * 0.09); o.stop(t0 + i * 0.09 + 0.3);
    });
  } catch (e) { /* audio blocked — fine */ }
}

// One-tap: copy the whole trade plan as broker-ready text
async function copyTradePlan() {
  if (!LAST_SCAN) { toast('Run a scan first ⚡', true); return; }
  const s = LAST_SCAN, d = s.symbol.dp;
  let txt;
  if (s.plan) {
    txt = `${s.symbol.name} ${s.direction} (${s.tf.toUpperCase()}) — Sonic AI ${s.confidence}%\n` +
      `Entry: ${fmt(s.plan.entry, d)}\nStop-Loss: ${fmt(s.plan.stopLoss, d)} (${s.plan.slPips} pips)\n` +
      s.plan.takeProfits.map(t => `${t.label}: ${fmt(t.price, d)} (+${t.pips} pips, ${t.rr}R)`).join('\n') +
      `\nMoney plan: 30% off at TP1, 40% at TP2, run 30% to TP3. SL → breakeven after TP1.`;
  } else {
    const bs = s.pending.find(p => p.type === 'BUY STOP'), ss = s.pending.find(p => p.type === 'SELL STOP');
    txt = `${s.symbol.name} WAIT (${s.tf.toUpperCase()}) — Sonic OCO breakout plan\n` +
      (bs ? `Buy Stop: ${fmt(bs.price, d)} · SL ${fmt(bs.sl, d)}\n` : '') +
      (ss ? `Sell Stop: ${fmt(ss.price, d)} · SL ${fmt(ss.sl, d)}\n` : '');
  }
  txt += `\n— Sonic.Chart.Scanner · ${new Date().toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' })} SAST`;
  try {
    await navigator.clipboard.writeText(txt);
    toast('📋 Trade plan copied — paste it into your broker notes!');
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = txt; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('📋 Trade plan copied!'); }
    catch (e2) { toast('Could not copy — screenshot the plan instead.', true); }
    ta.remove();
  }
}

// Owner: reset a locked-out client's password
async function ownerResetPassword() {
  const idf = $('#ocResetId').value.trim();
  if (!idf) { msg('#ocResetMsg', 'Enter the client email or phone number.', false); return; }
  const pw = prompt('Set a NEW password for ' + idf + ' (min 6 characters):');
  if (pw == null) return;
  if (pw.length < 6) { msg('#ocResetMsg', 'Password must be at least 6 characters.', false); return; }
  msg('#ocResetMsg', 'Resetting…', true);
  try {
    await api('/api/owner/reset-password', { method: 'POST', body: JSON.stringify({ identifier: idf, password: pw }) });
    msg('#ocResetMsg', '✅ Password reset — WhatsApp the client their new password. Old sessions were signed out.', true);
    $('#ocResetId').value = '';
  } catch (e) { msg('#ocResetMsg', e.message, false); }
}

async function runScan() {
  $('#btnScan').disabled = true; $('#chartLoad').classList.remove('hidden');
  $('#chartLoad').textContent = 'SONIC AI ANALYSING ' + CURRENT.symbol + '…';
  try {
    const j = await api(`/api/scan?symbol=${CURRENT.symbol}&tf=${CURRENT.tf}`);
    LAST_SCAN = j; renderScan(j); drawChart();
    // show the taken / not-taken tracker for this fresh signal
    $('#trackRow').classList.remove('hidden');
    $('#trackDone').classList.add('hidden');
    $('#btnTaken').disabled = false; $('#btnSkipped').disabled = false;
    chime(j.direction === 'LONG' ? [660, 880, 1320] : j.direction === 'SHORT' ? [880, 660, 440] : [520, 520]);
    toast('Scan complete: ' + j.direction + ' bias, ' + j.confidence + '% confidence');
  } catch (e) {
    if (e.code === 'SUB_REQUIRED') { closeDash(); $('#payModal').classList.remove('hidden'); }
    else toast(e.message, true);
  } finally {
    $('#btnScan').disabled = false; $('#chartLoad').classList.add('hidden'); $('#chartLoad').textContent = 'SCANNING MARKET…';
  }
}

/* ---------------- trade journal ---------------- */
async function logSignal(taken) {
  if (!LAST_SCAN) return;
  const s = LAST_SCAN;
  const snapshot = {
    symbol: s.symbol.id, name: s.symbol.name, tf: s.tf, direction: s.direction, confidence: s.confidence,
    entry: s.plan ? s.plan.entry : s.price, sl: s.plan ? s.plan.stopLoss : null,
    tps: s.plan ? s.plan.takeProfits.map(t => t.price) : [], dp: s.symbol.dp,
  };
  try {
    const r = await api('/api/journal', { method: 'POST', body: JSON.stringify({ taken, snapshot }) });
    $('#btnTaken').disabled = true; $('#btnSkipped').disabled = true;
    const done = $('#trackDone'); done.classList.remove('hidden');
    done.textContent = taken ? '✅ Logged as TAKEN — close it from your Journal when it finishes.' : '⏭ Logged as SKIPPED.';
    toast(taken ? 'Signal logged to journal as TAKEN' : 'Logged as skipped');
    refreshJournalMini();
  } catch (e) { toast(e.message, true); }
}

async function openJournal() {
  $('#journalModal').classList.remove('hidden');
  // exports use token query param (direct links don't send headers)
  $('#btnXlsx').href = '/api/journal/export.xlsx?t=' + encodeURIComponent(TOKEN);
  $('#btnPdf').href = '/api/journal/export.pdf?t=' + encodeURIComponent(TOKEN);
  $('#jList').innerHTML = '<div class="tiny dim">Loading journal…</div>';
  try {
    const j = await api('/api/journal');
    renderJournal(j);
  } catch (e) {
    $('#jList').innerHTML = '<div class="tiny dim">' + e.message + '</div>';
  }
}

function renderJournal(j) {
  const st = j.stats;
  $('#jStats').innerHTML = [
    ['w', st.wins, 'WINS'], ['l', st.losses, 'LOSSES'], ['', st.open, 'OPEN TRADES'],
    ['', st.skipped, 'SKIPPED'], ['', st.bes, 'BREAK-EVEN'], ['wr', st.winRate + '%', 'WIN RATE'],
  ].map(([c, v, l]) => `<div class="j-stat ${c}"><b>${v}</b><span>${l}</span></div>`).join('');
  const leaders = Object.entries(st.bySym || {}).sort((a, b) => (b[1].w - b[1].l) - (a[1].w - a[1].l)).slice(0, 5);
  $('#jSyms').innerHTML = leaders.length
    ? 'Best markets for you: ' + leaders.map(([s, r]) => `<b>${s}</b> (${r.w}W/${r.l}L)`).join(' · ')
    : 'Close your first trades to see which markets pay you best.';
  if (!j.entries.length) { $('#jList').innerHTML = '<div class="tiny dim">No signals logged yet. Run a scan, then hit TRADE TAKEN or TRADE NOT TAKEN.</div>'; return; }
  $('#jList').innerHTML = j.entries.map(e => {
    const s = e.snapshot;
    const when = new Date(e.at).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const lv = s.entry ? ` @ ${fmt(s.entry, s.dp || 2)}` + (s.sl ? ` · SL ${fmt(s.sl, s.dp || 2)}` : '') + (s.tps.length ? ` · TP ${s.tps.map(t => fmt(t, s.dp || 2)).join(' / ')}` : '') : '';
    const acts = e.outcome === 'OPEN' ? `
      <div class="j-actions">
        <button class="j-btn win" data-close-out="WIN" data-id="${e.id}">🏆 WIN</button>
        <button class="j-btn loss" data-close-out="LOSS" data-id="${e.id}">✖ LOSS</button>
        <button class="j-btn" data-close-out="BE" data-id="${e.id}">➖ BREAK-EVEN</button>
        <button class="j-btn" data-del="${e.id}">🗑 Delete</button>
      </div>` : `<div class="j-actions"><button class="j-btn" data-del="${e.id}">🗑 Delete</button></div>`;
    const safeDir = /^(LONG|SHORT|NEUTRAL)$/.test(s.direction) ? s.direction : 'NEUTRAL';
    return `<div class="j-item">
      <div class="j-top"><span class="j-sym">${escapeHtml(s.name || s.symbol)}</span>
        <span class="j-dir ${safeDir}">${safeDir}</span>
        <span class="tiny dim">${escapeHtml(s.tf.toUpperCase())} · ${Number(s.confidence) || 0}% · ${when}</span>
        <span class="j-out ${e.outcome}">${e.outcome === 'OPEN' ? '● OPEN' : e.outcome}</span></div>
      <div class="j-meta">${escapeHtml(s.symbol)}${lv}${e.tpHit ? ' · closed at TP ' + fmt(e.tpHit, s.dp || 2) : ''}${e.note ? ' · ' + escapeHtml(e.note) : ''}${e.auto ? ' 🤖' : ''}</div>
      ${acts}</div>`;
  }).join('');
  $$('#jList [data-close-out]').forEach(b => b.onclick = () => closeEntry(b.dataset.id, b.dataset.closeOut));
  $$('#jList [data-del]').forEach(b => b.onclick = async () => { await api('/api/journal/' + b.dataset.del, { method: 'DELETE' }); openJournal(); refreshJournalMini(); });
}

async function closeEntry(jid, outcome) {
  try {
    await api('/api/journal/' + jid + '/close', { method: 'POST', body: JSON.stringify({ outcome }) });
    toast(outcome === 'WIN' ? '🏆 Winner logged — well traded!' : outcome === 'LOSS' ? 'Loss logged. Next one.' : 'Break-even logged.');
    openJournal(); refreshJournalMini();
  } catch (e) { toast(e.message, true); }
}

async function refreshJournalMini() {
  try {
    const j = await api('/api/journal');
    const st = j.stats;
    $('#journalMini').innerHTML = st.taken || st.logged
      ? `Record: <b>${st.wins}W</b> / <span style="color:var(--red);font-weight:800">${st.losses}L</span> · win rate <b>${st.winRate}%</b><br>Open trades: ${st.open} · Signals logged: ${st.logged}`
      : 'Scan a market, then log TAKEN or NOT TAKEN — your win record builds here.';
  } catch (e) { /* sub-gated */ }
}

function renderScan(j) {
  const sesNames = { asia: 'Asia', london: 'London', ny: 'New York' };
  $('#verdict').classList.remove('hidden');
  const badge = $('#dirBadge');
  badge.textContent = j.direction === 'NEUTRAL' ? '⏸ WAIT' : (j.direction === 'LONG' ? '▲ LONG' : '▼ SHORT');
  badge.className = 'dir-badge ' + j.direction;
  $('#confNum').textContent = j.confidence;
  $('#sumText').textContent = j.summary;
  $('#vRsi').textContent = j.rsi;
  $('#vAtr').textContent = fmt(j.atr, j.symbol.dp);
  $('#vSess').textContent = (j.session.activeSessions.map(s => sesNames[s]).join(' + ') || 'None') + (j.session.killzone ? ' · KZ' : '');

  if (j.plan) {
    $('#planGrid').classList.remove('hidden');
    const ps = $('#planSide'); ps.textContent = j.plan.side; ps.className = 'pill ' + j.plan.side;
    const rows = [
      ['Entry (' + j.plan.entryType + ')', fmt(j.plan.entry, j.symbol.dp), ''],
      ['Entry zone', fmt(j.plan.entryZone.low, j.symbol.dp) + ' – ' + fmt(j.plan.entryZone.high, j.symbol.dp), ''],
      ['Stop-Loss', fmt(j.plan.stopLoss, j.symbol.dp), j.plan.slPips + ' pips'],
      ...j.plan.takeProfits.map(t => [t.label + ' (' + t.rr + 'R)', fmt(t.price, j.symbol.dp), '+' + t.pips + ' pips']),
    ];
    $('#planTable').innerHTML = rows.map(([k, v, m], i) =>
      `<tr class="${i === 2 ? 'hl' : ''}"><td><span class="lv-tag">${k}</span></td><td>${v} <span class="lv-tag">${m}</span></td></tr>`).join('');
    $('#planNote').textContent = 'Money plan: TP1 bank ~30%, TP2 ~40%, let ~30% run to TP3. Move SL to entry after TP1 hits.';
  } else {
    $('#planGrid').classList.remove('hidden');
    $('#planSide').textContent = 'WAIT'; $('#planSide').className = 'pill';
    $('#planTable').innerHTML = `<tr><td><span class="lv-tag">No market order — use the breakout OCO plan on the right: stop-entries catch the expansion either way.</span></td></tr>`;
    $('#planNote').textContent = '';
  }
  $('#pendList').innerHTML = j.pending.map(p => `
    <div class="pend">
      <div class="pend-type ${p.type.startsWith('BUY') ? 'buy' : 'sell'}">${p.type}</div>
      <div class="pend-price">${fmt(p.price, j.symbol.dp)}</div>
      <div class="pend-why">${p.why}</div>
      <div class="pend-meta">SL <b>${fmt(p.sl, j.symbol.dp)}</b> · ${p.tpHint}</div>
    </div>`).join('');

  $('#reasons').classList.remove('hidden');
  $('#reasonList').innerHTML = j.reasons.map(rz => `<li class="${rz.side}">${rz.txt}</li>`).join('');

  // live news chips under the verdict
  let nb = document.getElementById('newsChips');
  if (!nb) { nb = document.createElement('div'); nb.id = 'newsChips'; nb.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px'; $('#verdict').appendChild(nb); }
  nb.innerHTML = (j.news || []).map(n => {
    const c = cd(n.minutesUntil);
    return `<span class="n-count ${c.cls}" title="Forecast ${escapeHtml(n.forecast)} vs Previous ${escapeHtml(n.previous)}">🗞️ ${escapeHtml(n.title)} (${n.currency}) — ${n.timeSAST}</span>`;
  }).join('');
}

/* ---------------- landing: sessions/reviews/ticker ---------------- */
function renderSessionCards() {
  fetch('/api/symbols').then(r => r.json()).then(j => {
    const h = j.sessionInfo.sastHour, act = j.sessionInfo.activeSessions;
    const fh = v => { const hh = Math.floor(v), mm = Math.round((v - hh) * 60); return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0'); };
    const till = (s, live) => {  // minutes until close (if live) or until next open
      let m = live ? Math.round((s.to - h) * 60) : Math.round(((s.from - h + 24) % 24) * 60);
      return m;
    };
    const fm = mins => { if (mins <= 0) return 'now'; const hh = Math.floor(mins / 60), mm = mins % 60; return hh ? `${hh}h ${mm}m` : `${mm}m`; };
    const fmtRange = s => `${fh(s.from)} – ${fh(s.to)} SAST`;
    // next session banner
    const upcoming = j.sessions
      .filter(s => !act.includes(s.id))
      .map(s => ({ s, m: till(s, false) })).sort((a, b) => a.m - b.m)[0];
    if ($('#sessNext')) {
      $('#sessNext').innerHTML = act.length
        ? `🟢 <b>${act.map(x => ({asia:'ASIA',london:'LONDON',ny:'NEW YORK'}[x])).join(' + ')}</b> LIVE NOW` +
          (upcoming ? ` · next up: <b>${upcoming.s.name.replace(' Session', '')}</b> opens ${fh(upcoming.s.from)} (in ${fm(upcoming.m)})` : '')
        : upcoming ? `⏳ Next session: <b>${upcoming.s.name.replace(' Session', '')} opens ${fh(upcoming.s.from)} SAST</b> — in ${fm(upcoming.m)}` : '';
    }
    $('#sessGrid').innerHTML = j.sessions.map(s => {
      const live = act.includes(s.id);
      const prog = live ? Math.min(100, Math.round((h - s.from) / (s.to - s.from) * 100)) : 0;
      const cnt = live
        ? `<div class="sess-count live">● OPEN NOW — closes ${fh(s.to)} (in ${fm(till(s, true))})</div>`
        : `<div class="sess-count next">○ opens ${fh(s.from)} — in ${fm(till(s, false))}</div>`;
      return `<div class="sess-card ${live ? 'live' : ''}">
        ${live ? '<span class="sess-badge">● LIVE NOW</span>' : ''}
        <h3>${s.name}</h3>
        <div class="sess-time" style="color:${s.color}">${fmtRange(s)}</div>
        <div class="sess-hours">Opens <b>${fh(s.from)}</b> · Closes <b>${fh(s.to)}</b> South African time</div>
        <p class="tiny dim">${s.id === 'asia' ? 'Ranging builds, JPY/AUD/NZD flows. The calm before London expansion.' :
          s.id === 'london' ? 'Highest forex liquidity. EUR/GBP/XAU moves form here — Sonic weighs London signals heavier.' :
          'USD pairs, indices & oil take over. London–NY overlap (14:00–17:30) is prime time.'}</p>
        <div class="sess-bar"><i style="width:${prog}%;background:${s.color}"></i></div>${cnt}</div>`;
    }).join('');
  }).catch(() => {});
}

/* ---------------- live news events (FOMC / NFP / CPI / PPI…) ---------------- */
let NEWS = [];
async function loadNews() {
  try {
    const j = await fetch('/api/news').then(r => r.json());
    NEWS = j.high.length ? j.high : j.events;
    renderNewsHome(j);
    renderNewsDash(j);
  } catch (e) { /* keep old data */ }
}
const cd = mins => {
  if (mins <= -60) return { txt: `released ${Math.floor(-mins / 60)}h ago`, cls: 'done' };
  if (mins <= 0) return { txt: mins > -30 ? 'JUST RELEASED' : 'LIVE NOW', cls: 'soon' };
  if (mins < 120) return { txt: `in ${mins} min`, cls: 'soon' };
  if (mins < 1440) return { txt: `in ${Math.floor(mins / 60)}h ${mins % 60}m`, cls: 'today' };
  return { txt: `in ${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`, cls: 'later' };
};
function renderNewsHome(j) {
  const grid = $('#newsGrid'); if (!grid) return;
  const list = j.events.filter(e => e.minutesUntil > -30).slice(0, 10);
  if (!list.length) { grid.innerHTML = '<div class="tiny dim">No high-impact events scheduled right now — clear conditions ahead.</div>'; }
  else grid.innerHTML = list.map(e => {
    const c = cd(e.minutesUntil);
    return `<div class="news-item ${e.impact.toLowerCase()} ${e.key ? 'key' : ''}">
      <div class="n-time"><div class="d">${e.timeSAST.split(', ')[0] || e.timeSAST}</div><div class="t">${(e.timeSAST.match(/\d{2}:\d{2}/) || [''])[0]}</div></div>
      <div class="n-body">
        <div class="n-title">${escapeHtml(e.title)}<span class="cur">${e.currency}</span><span class="badge-${e.impact.toLowerCase() === 'high' ? 'high' : 'med'}">${e.impact}</span></div>
        <div class="n-meta">${e.actual ? `Actual <b style="color:var(--grn)">${escapeHtml(e.actual)}</b> vs ` : ''}Forecast <b>${escapeHtml(e.forecast)}</b> · Previous <b>${escapeHtml(e.previous)}</b>${e.key ? ' · 🎯 KEY EVENT' : ''}${e.scheduled ? ' · 🗓️ scheduled (confirm exact time on feed day)' : ''}<br>Moves: ${e.instruments.map(escapeHtml).join(' · ')}</div>
      </div>
      <span class="n-count ${c.cls}">${c.txt}</span></div>`;
  }).join('');
  if ($('#newsNext')) {
    const n = j.nextKey || list[0];
    $('#newsNext').innerHTML = n && n.minutesUntil > 0
      ? `⚠️ NEXT RED-FOLDER: <b>${escapeHtml(n.title)}</b> (${n.currency}) — ${n.timeSAST} SAST · ${cd(n.minutesUntil).txt}`
      : '';
    $('#newsNext').style.display = n && n.minutesUntil > 0 ? '' : 'none';
  }
}
function renderNewsDash(j) {
  const ul = $('#newsList'); if (!ul) return;
  const list = j.high.filter(e => e.minutesUntil > -30).slice(0, 5);
  if (!list.length) { ul.innerHTML = '<li class="tiny dim">No red-folder events near.</li>'; return; }
  ul.innerHTML = list.map(e => {
    const c = cd(e.minutesUntil);
    return `<li class="high" title="${escapeHtml(e.title)} — moves ${e.instruments.join(', ')}">
      <span class="nl-c">${c.txt}</span>
      <div class="nl-t">${escapeHtml(e.title)} <span class="dim">${e.currency}</span></div>
      <div class="nl-m">${e.timeSAST} · F ${escapeHtml(e.forecast)} vs P ${escapeHtml(e.previous)}</div></li>`;
  }).join('');
}

function loadReviews() {
  fetch('/api/reviews').then(r => r.json()).then(j => {
    const seed = [
      { name: 'Sipho D.', rating: 5, text: 'The session kill-zone alerts changed my trading. London opens and I already know the bias. Clocked TP2 three times last week on GBPJPY.' },
      { name: 'Ané V.', rating: 5, text: 'Finally a scanner that tells you WHY. The reasons under each signal taught me more than a R5000 course did.' },
      { name: 'Kagiso M.', rating: 4, text: 'Use it on my phone at work between meetings. Set the buy stops and sell limits, get on with my day. Solid.' },
    ];
    const all = j.reviews.length ? j.reviews.slice(0, 9) : seed;
    $('#revGrid').innerHTML = all.map(rv => `
      <div class="rev"><div class="rev-stars">${'★'.repeat(rv.rating)}${'☆'.repeat(5 - rv.rating)}</div>
      <div class="rev-name">${escapeHtml(rv.name)} <span class="tiny dim">· verified member</span></div>
      <div class="rev-text">${escapeHtml(rv.text)}</div></div>`).join('');
    const avg = all.length ? (all.reduce((s, r) => s + r.rating, 0) / all.length) : 5;
    $('#starsBig').textContent = '★'.repeat(Math.round(avg)) + '☆'.repeat(5 - Math.round(avg));
    $('#revSummary').textContent = `${avg.toFixed(1)} / 5 average · ${(2500 + j.count).toLocaleString('en-ZA')} traders in the community`;
    $('#statAvg').textContent = avg.toFixed(1) + '★';
  }).catch(() => {});
}
async function postReview() {
  if (!USER) { $('#authModal').classList.remove('hidden'); switchTab('in'); msg('#revMsg', 'Sign in first, then post your review.', false); return; }
  try {
    await api('/api/reviews', { method: 'POST', body: JSON.stringify({ rating: starRating, text: $('#revText').value }) });
    $('#revText').value = ''; msg('#revMsg', '✅ Review posted — thanks for the love!', true); loadReviews();
  } catch (e) { msg('#revMsg', e.message, false); }
}
function buildTicker() {
  const items = ['EUR/USD 1.0862', 'GBP/JPY 197.44', 'XAU/USD 2389.5', 'BTC/USD 64820', 'US30 39120', 'WTI OIL 78.42', 'NAS100 17965', 'USD/JPY 156.31', 'ETH/USD 3412', 'S&P500 5470', 'GBP/USD 1.2718', 'XAG/USD 28.44'];
  const html = items.map(t => { const [s, p] = t.split(' '); const up = Math.random() > .5; return `<span>${s} <b class="${up ? 'up' : 'down'}">${p} ${up ? '▲' : '▼'}</b></span>`; }).join('');
  $('#ticker').innerHTML = html + html;
}
function animateCounters() {
  $$('.stat-num[data-count]').forEach(el => {
    const target = +el.dataset.count; if (!target) return;
    const kfmt = el.dataset.kfmt === '1';   // render 2500 as "2.5K+"
    let cur = 0; const step = Math.max(1, Math.round(target / 90));
    const iv = setInterval(() => {
      cur += step;
      if (cur >= target) {
        cur = target; clearInterval(iv);
        el.textContent = kfmt
          ? (target / 1000).toLocaleString('en-ZA', { maximumFractionDigits: 1 }).replace(',', '.') + 'K+'
          : target.toLocaleString('en-ZA');
        return;
      }
      el.textContent = cur.toLocaleString('en-ZA') + '+';
    }, 22);
  });
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
