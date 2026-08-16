# 🚀 Sonic.Chart.Scanner — Go-Live Deployment Guide
### Domain: sonicchartscanner.co.za | Stack: Node.js + Express | Est. time: ~30 min

---

## STEP 1 — Register the domain (~R89–150/year)

1. Go to **domains.co.za**, **Afrihost** or **1-grid.co.za**
2. Search: `sonicchartscanner.co.za` (checked available ✅ on 15 Aug 2026)
3. Create account → pay by card/EFT/instant EFT
4. When asked about hosting/nameservers — **skip everything**, you only need the domain. We use free DNS hosting inside the registrar panel.

---

## STEP 2 — Put the code on GitHub (free)

1. github.com → **Sign up** (free) → **New repository**
2. Name: `sonic-chart-scanner` → **Private** → Create
3. Click **"uploading an existing file"** → drag ALL files from this project folder (`sonic-scanner/`) EXCEPT `node_modules`, `data.json`, `news-cache.json`
4. Commit

*(Alternative: I can zip the project and you upload the zip via GitHub web UI — same result.)*

---

## STEP 3 — Deploy on Render (free tier)

1. **render.com** → Sign up with GitHub
2. **New → Web Service** → pick `sonic-chart-scanner` repo
3. Render auto-detects `render.yaml`/Dockerfile. Confirm:
   - Name: `sonic-chart-scanner`
   - Region: **London** (closest fast region to SA) or Frankfurt
   - Plan: **Free**
4. Add **Environment Variables** (Render dashboard → Environment):
   ```
   SONIC_PREVIEW = off
   NODE_ENV = production
   OWNER_PASSWORD = <pick a STRONG new owner password>
   ```
   **Payments — TWO options (both already built in):**
   ```
   OPTION A (card/instant EFT, automatic): PAYSTACK_SECRET_KEY = sk_live_xxxxx   ← paystack.com/za
                                           PAYSTACK_PLAN_CODE  = PLN_xxxxx       ← R200/week plan you create there
   OPTION B (manual EFT, works day 1):  nothing at all → clients tap "WhatsApp us to pay by EFT",
             they EFT you R200, you open the app as owner → 👑 OWNER CONSOLE → type their email → ACTIVATE. Done.
   ```
5. Deploy → you get **`https://sonic-chart-scanner.onrender.com`** — free permanent link ✅

> ⚠️ Free plan sleeps after 15 min idle; first visitor waits ~30s. To keep it always-on: Render Starter ≈ $7/mo (~R130). Recommended once paying clients join.

---

## STEP 4 — Point sonicchartscanner.co.za at Render

In your registrar's DNS panel add:

| Type | Host/Name | Value |
|---|---|---|
| `CNAME` | `www` | `sonic-chart-scanner.onrender.com` |
| `A` or `ALIAS/ANAME` | `@` (root) | per Render's custom-domain instructions (they show the exact record in: Render → your service → Settings → Custom Domains → Add `sonicchartscanner.co.za` + `www.sonicchartscanner.co.za`) |

Then in **Render → Settings → Custom Domains** add both names. Render auto-issues **free HTTPS** (Let's Encrypt). Wait 10–60 min for DNS. Done ✅

---

## STEP 5 — Switch on payments (Paystack for automatic, EFT for day 1)

**A) 🥇 Paystack (automatic card + Instant EFT billing, R200/week):**
1. **paystack.com/za** → Sign up (free) → business verification (ID + bank)
2. Dashboard → **Settings → API Keys & Webhooks** → copy your **Live Secret Key** (`sk_live_...`)
3. Dashboard → **Plans → New Plan**: name "Sonic Weekly", price **R200**, interval **weekly** → copy plan code (`PLN_...`)
4. Render env vars: `PAYSTACK_SECRET_KEY` + `PAYSTACK_PLAN_CODE` → redeploy → the paywall button goes live automatically
5. Webhook: Paystack → Settings → API Keys & Webhooks → add `https://sonicchartscanner.co.za/api/paystack/webhook` (covers weekly renewals even if the client closes their browser)
6. Test with YOUR OWN R200 real charge → refund in Paystack dashboard.

**B) 🥈 EFT (works TODAY, zero setup):** clients tap "WhatsApp us to pay by EFT" on the paywall → you bank the R200 → sign in as owner → sidebar **👑 OWNER CONSOLE** → type their email/phone → **ACTIVATE** (7 days). Revoke button included.

---

## STEP 6 — Data persistence (important before real clients)

User accounts, journals and subscriptions live in `data.json`.
On Render: add a **1GB Disk** ($0.25/GB/mo) mounted at `/var/data`, then set env var:
```
SONIC_DATA_DIR = /var/data
```
→ data survives restarts/redeploys. (Already coded in `lib/db.js` + `lib/news.js` ✅)

---

## Pre-launch checklist
- [ ] Test signup with a NEW email/phone (client journey)
- [ ] Unpaid client hits the paywall — NO demo/test button anywhere (demo activation was REMOVED ✅)
- [ ] Pay R200 for real on Paystack → access unlocks automatically → refund yourself
- [ ] EFT flow: owner console activates a test account → they get in → revoke → they're out
- [ ] `SONIC_PREVIEW=off` confirmed → unknown users hit paywall
- [ ] Owner login (your phone + password) → full access, no paywall
- [ ] Risk disclaimer visible (already in footer ✅)
- [ ] WhatsApp button → 075 395 8316 ✅

*Questions mid-setup — just message me here. I'll walk each screen with you.* 👑
