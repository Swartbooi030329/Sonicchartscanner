'use strict';
/**
 * Tiny durable JSON store for Sonic.Chart.Scanner
 * Persists users, sessions, subscriptions and reviews to data.json
 * (atomic write via temp-file rename).
 */
const fs = require('fs');
const path = require('path');

// On hosts with a mounted disk (e.g. Render /var/data), data survives restarts.
const DIR = process.env.SONIC_DATA_DIR || path.join(__dirname, '..');
try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) {}
const DATA = path.join(DIR, 'data.json');

let state = {
  users: [],          // {id, name, identifier, kind:'email'|'phone', hash, createdAt}
  sessions: {},       // token -> {u, exp}
  reviews: [],        // {id, userId, name, rating, text, createdAt, approved:true}
  subs: {},           // userId -> {plan, amount, currency, activeUntil, method, history:[]}
  journal: [],        // {id, userId, at, snapshot:{symbol,tf,direction,confidence,entry,sl,tps,pending}, taken, outcome:null|'WIN'|'LOSS'|'BE', closedAt, note}
};

function load() {
  try {
    const raw = fs.readFileSync(DATA, 'utf8');
    state = Object.assign(state, JSON.parse(raw));
  } catch (e) { /* fresh start */ }
}

let queued = false;
function save() {
  if (queued) return;
  queued = true;
  setImmediate(() => {
    queued = false;
    try {
      const tmp = DATA + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
      fs.renameSync(tmp, DATA);
    } catch (e) { console.error('DB save failed', e); }
  });
}

load();

module.exports = { state, save };
