/**
 * Studio inbox for the store: quiz sign-ups, waitlists, Custom enquiries, planner partner applications and orders.
 *
 * Install (in the business Google account):
 * 1. Make a new Google Sheet called "Studio". Extensions > Apps Script. Paste this file over Code.gs.
 * 2. Set OWNER_EMAIL below. Save.
 * 3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Deploy and allow access.
 * 4. Copy the web app address into CONFIG.studio in assets/site.js.
 *
 * Tabs "Leads", "Enquiries", "Partners" and "Orders" are created on first use. The Orders tab has a
 * "partner" column: filter it at the start of each month to work out commissions (15% per live site).
 * Payments: add a Script Property STRIPE_KEY (Project Settings > Script properties) holding a Stripe restricted
 * key that can only READ Checkout Sessions. The order form then opens only for couples Stripe says have paid,
 * locks the plan to what they paid for, and each order row shows the payment check.
 * Run tidyOrders() once from the editor to re-lay-out an older Orders tab.
 * Photos go to Google Drive in "Studio orders/<orderId>"; the folder is renamed with the couple's names
 * when the order arrives, and its link is saved in the Orders tab.
 */
const OWNER_EMAIL = 'vowerie@gmail.com' // gets an email for each order, enquiry and partner application. Blank skips emails.
const ROOT_FOLDER = 'Studio orders'
const EMAIL = /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/

function doPost(e) {
  const p = (e && e.parameter) || {}
  const lock = LockService.getScriptLock()
  lock.waitLock(20000)
  try {
    if (p.type === 'photo') return json(savePhoto(p))
    if (['lead', 'partner', 'enquiry'].indexOf(p.type) >= 0 && !allow(p.type)) return json({ ok: false, error: 'busy' })
    if (p.type === 'lead') {
      append('Leads', clean(p, ['data']))
      try { emailMatch(p) } catch (err) { console.error(err) } // the lead is already saved
      return json({ ok: true })
    }
    if (p.type === 'partner') {
      append('Partners', clean(p))
      notify('New Planner Partner application: ' + (p.business || ''), p)
      return json({ ok: true })
    }
    if (p.type === 'enquiry') {
      append('Enquiries', clean(p))
      notify('New Custom enquiry: ' + (p.names || ''), p)
      return json({ ok: true })
    }
    if (p.type === 'order') {
      const owner = isPreview(p.sessionId), v = owner ? null : verify(p.sessionId)
      if (!ORDER_ID.test(p.orderId) || (v && v.configured && !v.paid)) return json({ ok: false, error: 'unpaid' }) // nobody can order, or send our emails, without paying
      if (!owner && sessionUsed(p.sessionId)) return json({ ok: true }) // pressed Send twice: already saved
      const folder = orderFolder(p.orderId)
      folder.setName(p.orderId + ' · ' + [p.name1, p.name2].filter(String).join(' & '))
      const row = clean(p, ['paidUSD', 'country', 'currency', 'paidAmount', 'payCheck', 'status'].concat(owner || !v.configured ? [] : ['extras'])); row.photos = folder.getUrl()
      try { // the couple's browser can't tell when a photo is lost on the way, so count what arrived
        const want = Math.min(+p.photoCount || 0, 60), it = folder.getFiles(); let got = 0
        while (it.hasNext()) { it.next(); got++ }
        if (got < want) row.photoCheck = '⚠ Only ' + got + ' of ' + want + ' photos arrived. Ask the couple to email the rest.'
      } catch (err) { console.error(err) } // never lose an order over this
      if (owner) row.payCheck = 'PREVIEW · owner test, not a real order'
      else if (v && v.configured) {
        row.payCheck = '✓ Paid ' + v.amount + (v.plan && v.plan !== p.plan ? ' · ⚠ paid for ' + v.items : '')
        row.extras = Object.keys(v.extras).map(k => k + ':' + v.extras[k]).join(',')
        row.paidUSD = v.usd; row.country = v.country; row.currency = v.currency; row.paidAmount = v.amount
      } else row.payCheck = '⚠ NOT CHECKED: Stripe didn’t answer. Look for the payment in Stripe before you start.'
      addOrder(row)
      notifyOrder(row)
      if (owner || v.configured) try { confirmCouple(row) } catch (err) { notify('Couple confirmation email failed: ' + row.orderId, { error: String(err), email: row.email }) }
      try { buildStats() } catch (err) {}
      return json({ ok: true })
    }
    return json({ ok: false, error: 'unknown type' })
  } finally {
    lock.releaseLock()
  }
}

// GET ?action=verify&session=cs_...&callback=fn  (the order form asks this before it opens)
function doGet(e) {
  const p = (e && e.parameter) || {}
  // mode says which kind of Stripe key is in place, never the key itself
  const k = PropertiesService.getScriptProperties().getProperty('STRIPE_KEY') || ''
  let out = { ok: true, service: 'studio', mode: /^rk_live_/.test(k) ? 'live' : /^(rk|sk)_test_/.test(k) ? 'test' : k ? 'other' : 'none' }
  if (p.action === 'verify') {
    const v = isPreview(p.session) ? { configured: true, paid: true, plan: p.plan || 'dfy', extras: parseExtras(p.extras, p.plan || 'dfy'), amount: 'preview', preview: true } : verify(p.session)
    out = { preview: !!v.preview, configured: v.configured, paid: !!v.paid, plan: v.plan || '', extras: v.extras || {}, email: v.email || '', amount: v.amount || '', scene: v.scene || '', ref: v.ref || '', used: v.paid && !v.preview ? sessionUsed(p.session) : false }
  }
  if (p.action === 'checkout') { try { out = { url: checkout(p) } } catch (err) { console.error(err); out = { url: '' } } }
  if (p.action === 'board') { try { out = board(p.code) } catch (err) { console.error(err); out = { ok: false, why: 'error' } } }
  if (p.action === 'guide') { try { out = guide(p.code) } catch (err) { console.error(err); out = { ok: false, why: 'error' } } }
  if (p.action === 'welcome') { try { out = welcome(p.session) } catch (err) { console.error(err); out = { sent: false } } }
  if (p.callback && /^[\w.]{1,40}$/.test(p.callback))
    return ContentService.createTextOutput(p.callback + '(' + JSON.stringify(out) + ')').setMimeType(ContentService.MimeType.JAVASCRIPT)
  return json(out)
}

// Asks Stripe whether this checkout was paid, and what for. Needs the STRIPE_KEY script property.
function verify(sid) {
  const key = PropertiesService.getScriptProperties().getProperty('STRIPE_KEY')
  if (!key) return { configured: false }
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(String(sid || ''))) return { configured: true, paid: false }
  if (/^(rk|sk)_live_/.test(key) && /^cs_test_/.test(sid)) return { configured: true, paid: false } // pretend money never counts on the real store
  const r = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions/' + sid + '?expand[]=line_items',
    { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true })
  // 404 = Stripe doesn't know this checkout. Any other failure (a wrong or expired key, Stripe down, a test key asked
  // about a real payment) is our problem, not the couple's: let them in and mark the order "not verified".
  const live = /^(rk|sk)_live_/.test(key)
  if (r.getResponseCode() !== 200) return { configured: r.getResponseCode() === 404 && live === (String(sid).indexOf('cs_live_') === 0), paid: false }
  const s = JSON.parse(r.getContentText())
  const items = (s.line_items && s.line_items.data) || [], names = items.map(i => i.description || '')
  const plan = planOf(names)
  // the store sends "amalfi" or "amalfi_PLANNERCODE" along with the payment, so the form knows it on any device
  const came = /^(villa|mustique|amalfi|cathedral|custom)(?:_([\w-]{2,30}))?$/.exec(String(s.client_reference_id || '')) || []
  return { configured: true, paid: s.payment_status === 'paid', scene: came[1] === 'custom' ? '' : came[1] || '', ref: came[2] || '', plan: plan, extras: extrasOf(items), items: names.join(' + '),
    email: (s.customer_details && s.customer_details.email) || '',
    country: (s.customer_details && s.customer_details.address && s.customer_details.address.country) || '',
    currency: String(s.currency || '').toUpperCase(),
    // the price in US dollars, even when the couple paid in their own currency
    usd: s.currency_conversion && String(s.currency_conversion.source_currency).toLowerCase() === 'usd' ? s.currency_conversion.amount_total / 100
      : String(s.currency).toLowerCase() === 'usd' ? (s.amount_total || 0) / 100 : '',
    amount: String(s.currency || '').toUpperCase() + ' ' + ((s.amount_total || 0) / 100).toFixed(2) }
}

// ---------- One payment for a plan and its extras ----------
// Only plain ids come from the store; names and prices live here (and in assets/site.js for display: change both).
const STORE = 'https://vowerie.com'
const PRICE = { dfy: ['Essential', 199], sig: ['Premium', 349], cus: ['Custom', 799] }
const EXTRA = {
  seat: { name: 'Seating chart', price: 49, plans: ['dfy'], max: 1 },
  std: { name: 'Save-the-date', price: 39, plans: ['dfy', 'sig', 'cus'], max: 1 },
  domain: { name: 'Your own web address', price: 49, plans: ['dfy'], max: 1 },
  rush: { name: 'Rush delivery', price: 59, plans: ['dfy', 'sig'], max: 1 },
  lang: { name: 'Extra language', price: 39, plans: ['dfy', 'sig', 'cus'], max: 3 }
}
const PAGES = { villa: '/shop/the-villa/', pearl: '/shop/the-pearl-beach/', mustique: '/shop/the-pearl-beach/', amalfi: '/shop/the-amalfi/', cathedral: '/shop/the-cathedral/' }

// "seat:1,lang:2" -> { seat: 1, lang: 2 }, keeping only what that plan can really add
function parseExtras(text, plan) {
  const out = {}
  String(text || '').split(',').forEach(s => {
    const a = s.split(':'), x = Object.prototype.hasOwnProperty.call(EXTRA, a[0]) ? EXTRA[a[0]] : null, n = Math.floor(+a[1])
    if (x && n > 0 && x.plans.indexOf(plan) >= 0) out[a[0]] = Math.min(n, x.max)
  })
  return out
}
function extrasOf(items) {
  const out = {}
  Object.keys(EXTRA).forEach(k => {
    const n = items.filter(i => String(i.description || '').toLowerCase().indexOf(k === 'seat' ? 'seating' : EXTRA[k].name.toLowerCase()) >= 0).reduce((a, i) => a + (i.quantity || 1), 0)
    if (n) out[k] = n
  })
  return out
}

// Makes a Stripe checkout page and returns its address. Needs a key that may write Checkout Sessions.
function checkout(p) {
  const key = PropertiesService.getScriptProperties().getProperty('STRIPE_KEY')
  if (!key || !Object.prototype.hasOwnProperty.call(PRICE, p.plan) || !allow('checkout', 200)) return ''
  const x = parseExtras(p.extras, p.plan), scene = Object.prototype.hasOwnProperty.call(PAGES, p.scene) ? p.scene : ''
  const lines = [[PRICE[p.plan][0], PRICE[p.plan][1], 1]].concat(Object.keys(x).map(k => [EXTRA[k].name, EXTRA[k].price, x[k]]))
  const body = {
    mode: 'payment', 'adaptive_pricing[enabled]': 'true',
    success_url: STORE + '/order/?plan=' + p.plan + (scene ? '&scene=' + (scene === 'pearl' ? 'mustique' : scene) : '') + '&session_id={CHECKOUT_SESSION_ID}',
    cancel_url: STORE + (p.plan === 'cus' && !scene ? '/shop/custom/' : (PAGES[scene] || '/shop/'))
  }
  body.client_reference_id = (p.plan === 'cus' ? 'custom' : scene === 'pearl' ? 'mustique' : scene || 'custom') + (/^[\w-]{2,30}$/.test(p.ref || '') ? '_' + p.ref : '')
  lines.forEach((l, i) => {
    const at = 'line_items[' + i + ']'
    body[at + '[quantity]'] = String(l[2]); body[at + '[price_data][currency]'] = 'usd'
    body[at + '[price_data][unit_amount]'] = String(l[1] * 100); body[at + '[price_data][product_data][name]'] = l[0]
  })
  const r = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'post', payload: body, headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true })
  if (r.getResponseCode() !== 200) { console.error('checkout ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 300)); return '' }
  return JSON.parse(r.getContentText()).url || ''
}

function planOf(names) {
  const has = w => names.some(n => n.indexOf(w) >= 0)
  return (has('Custom') || has('Atelier')) ? 'cus' : (has('Premium') || has('Signature')) ? 'sig' : (has('Essential') || has('Done For You')) ? 'dfy' : ''
}

// Owner preview pass: ?session_id=preview_<PREVIEW_KEY> opens the form without paying. The key lives in Script properties.
function isPreview(sid) {
  const k = PropertiesService.getScriptProperties().getProperty('PREVIEW_KEY')
  return !!k && String(sid || '') === 'preview_' + k
}

function sessionUsed(sid) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Orders')
  if (!sh || sh.getLastRow() < 2) return false
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
  const c = head.indexOf(label('sessionId')); if (c < 0) return false
  return sh.getRange(2, c + 1, sh.getLastRow() - 1, 1).getValues().some(r => String(r[0]) === String(sid))
}

function savePhoto(p) {
  if (!ORDER_ID.test(p.orderId) || !p.data || p.data.length > 11e6 || !mayUpload(p.sessionId)) return { ok: false }
  const bytes = Utilities.base64Decode(p.data)
  if (bytes[0] !== -1 || bytes[1] !== -40) return { ok: false, error: 'not a jpeg' } // the form only ever sends JPEGs
  const name = (String(p.slot || '').replace(/[^\w-]/g, '').slice(0, 30) || 'photo') + '.jpg'
  orderFolder(p.orderId).createFile(Utilities.newBlob(bytes, 'image/jpeg', name))
  return { ok: true }
}

const ORDER_ID = /^\d{8}-[a-z0-9]{1,8}$/
const MAX_PHOTOS = 90 // per booking: more than twice what the form can hold, so a retry still fits

// Photos are only accepted for a paid booking whose details haven't arrived yet
function mayUpload(sid) {
  const cache = CacheService.getScriptCache(), key = 'up:' + sid, n = +cache.get(key) || 0
  if (!sid || String(sid).length > 220 || n >= MAX_PHOTOS) return false
  if (!n && !isPreview(sid)) { const v = verify(sid); if ((v.configured && !v.paid) || sessionUsed(sid)) return false }
  cache.put(key, String(n + 1), 21600)
  return true
}

// Public forms: a ceiling per hour, so a robot can't fill the Sheet or use up the day's emails
function allow(type, max) {
  max = max || 40
  const cache = CacheService.getScriptCache(), key = 'form:' + type + ':' + Math.floor(Date.now() / 36e5), n = +cache.get(key) || 0
  cache.put(key, String(n + 1), 7200)
  if (n === max) notify('Unusually many forms this hour: ' + type, { what: 'More than ' + max + ' in an hour, probably a robot. The rest of this hour is being ignored.' })
  return n < max
}

function orderFolder(orderId) {
  const id = String(orderId || 'no-id').replace(/[^\w-]/g, '').slice(0, 40)
  const roots = DriveApp.getFoldersByName(ROOT_FOLDER)
  const root = roots.hasNext() ? roots.next() : DriveApp.createFolder(ROOT_FOLDER)
  const it = root.getFolders()
  while (it.hasNext()) { const f = it.next(); if (f.getName().indexOf(id) === 0) return f }
  return root.createFolder(id)
}

// Adds a row, matching columns by header and adding new headers when a new field turns up.
function append(tab, obj) {
  const ss = SpreadsheetApp.getActiveSpreadsheet()
  const sh = ss.getSheetByName(tab) || ss.insertSheet(tab)
  obj = Object.assign({ received: new Date() }, obj)
  let headers = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : []
  Object.keys(obj).forEach(k => { if (headers.indexOf(k) < 0 && headers.length < 30) headers.push(k) })
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold')
  sh.setFrozenRows(1)
  sh.appendRow(headers.map(h => obj[h] === undefined ? '' : obj[h]))
}

// Drops internal keys and stops anything typed from being read as a formula.
function clean(p, drop) {
  const out = {}
  Object.keys(p).forEach(k => {
    if (k === 'type' || !/^[A-Za-z][A-Za-z0-9]{0,29}$/.test(k) || (drop || []).indexOf(k) >= 0) return
    let v = String(p[k]).slice(0, ['schedule', 'events', 'hotels'].indexOf(k) < 0 ? 5000 : 20000) // those three are lists: cutting one short would break it
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v
    out[k] = v
  })
  return out
}

// ---------- Orders tab: readable columns, newest first, status dropdown ----------
const ORDER_COLS = [
  ['status', 'Status', 120], ['received', 'Received', 120], ['couple', 'Couple', 170],
  ['sendEmail', 'Send email', 130], ['previewLink', 'Preview link', 180], ['siteLink', 'Invitation link', 180], ['guestLinks', 'Guest links', 180],
  ['dashLink', 'Dashboard link', 180], ['sheetLink', 'Google Sheet link', 180], ['liveSince', 'Live since', 100], ['emailLog', 'Emails sent', 200], ['planName', 'Plan', 140],
  ['payCheck', 'Payment', 170], ['scene', 'Scene', 110], ['date', 'Wedding date', 110], ['venue', 'Venue', 160],
  ['email', 'Email', 200], ['phone', 'Phone', 130], ['languages', 'Languages', 150], ['photos', 'Photos', 100], ['photoCheck', 'Photos missing', 200],
  ['domain', 'Own web address', 200], ['designRequests', 'Design requests', 260], ['colours', 'Colours', 150], ['story', 'Story', 300],
  ['schedule', 'Schedule', 240], ['events', 'Events', 240], ['groups', 'Guest groups', 220], ['hotels', 'Hotels', 240],
  ['transport', 'Getting there', 220], ['gifts', 'Gifts note', 220], ['dress', 'Dress code', 150], ['rsvpBy', 'RSVP by', 100],
  ['writtenIn', 'Form written in', 110], ['wordsEnglish', 'Words in English', 260], ['wordsFrench', 'Words in French', 260], ['wordsItalian', 'Words in Italian', 260],
  ['wordsSpanish', 'Words in Spanish', 260], ['wordsGerman', 'Words in German', 260], ['wordsOther', 'Words in another language', 260],
  ['hosts', 'Hosts line', 170], ['song', 'Song', 150], ['venueAddress', 'Venue address', 180],
  ['moodLink', 'Moodboard', 180], ['feel', 'Feel', 150], ['details', 'Details', 220], ['venueLinks', 'Venue links', 180],
  ['scenes', 'Spots to paint', 220], ['light', 'Light', 110], ['notes', 'Notes', 240], ['partner', 'Partner', 110],
  ['orderId', 'Order ID', 130], ['sessionId', 'Stripe checkout', 160],
  ['paidUSD', 'Paid (US$)', 100], ['country', 'Country', 80], ['currency', 'Paid in', 80], ['confirmSent', 'Couple emailed', 120]]
const STATUSES = ['New', 'Making it', 'Preview sent', 'Changes', 'Live', 'Refunded']
const SKIP = ['plan', 'name1', 'name2', 'extras', 'langOther', 'photoRights', 'photoCount', 'paidVia', 'paidAmount', 'startNow']
function label(k) { const c = ORDER_COLS.filter(c => c[0] === k)[0]; return c ? c[1] : k }

// Turns the raw form fields into the readable row.
function shapeOrder(o) {
  const r = Object.assign({}, o)
  r.status = r.status || 'New'
  r.couple = r.couple || [o.name1, o.name2].filter(String).join(' & ')
  const x = parseExtras(o.extras, o.plan)
  Object.keys(x).forEach(k => { r.planName = (r.planName || '') + ' + ' + (x[k] > 1 ? x[k] + ' × ' : '') + EXTRA[k].name.toLowerCase() })
  if (o.langOther) r.languages = [o.languages, 'also: ' + o.langOther].filter(String).join(' · ')
  r.scene = { villa: 'The Villa', mustique: 'The Pearl Beach', amalfi: 'The Amalfi', cathedral: 'The Cathedral' }[o.scene] || o.scene || ''
  if (o.plan === 'cus') r.scene = 'Own venue (Custom)'
  if (!r.payCheck || r.payCheck === 'not checked') r.payCheck = r.payCheck || ''
  ;['schedule', 'events', 'hotels'].forEach(k => { r[k] = pretty(o[k]) })
  return r
}
function pretty(v) {
  if (!v || v === '[]') return ''
  try { return JSON.parse(String(v).replace(/^'/, '')).map(x => Object.keys(x).map(k => x[k]).filter(String).join(' · ')).join('\n') } catch (e) { return v }
}

function addOrder(row) {
  const sh = ordersSheet(), r = shapeOrder(row)
  r.received = new Date()
  const head = headers(sh, Object.keys(r).filter(k => SKIP.indexOf(k) < 0))
  sh.insertRowAfter(1)
  sh.getRange(2, 1, 1, head.length).setValues([head.map(h => cell(r, h))])
  styleRow(sh, 2, head)
  colourRules(sh, head) // re-apply: inserting a row on top pushes the colour rules down a row
}
function ordersSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet()
  return ss.getSheetByName('Orders') || ss.insertSheet('Orders', 0)
}
// header labels in fixed order, plus any new field at the end
function headers(sh, keys) {
  let head = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].filter(String) : []
  if (!head.length) head = ORDER_COLS.map(c => c[1])
  keys.forEach(k => { const l = label(k); if (head.indexOf(l) < 0) head.push(l) })
  sh.getRange(1, 1, 1, head.length).setValues([head])
  return head
}
function cell(r, h) {
  const k = (ORDER_COLS.filter(c => c[1] === h)[0] || [h])[0]
  const v = r[k] === undefined ? '' : r[k]
  if (k === 'photos' && /^https:\/\/drive\.google\.com\/[^"]+$/.test(v)) return '=HYPERLINK("' + v + '","Open photos")'
  return typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v // a couple's words never run as a formula
}
function styleRow(sh, row, head) {
  sh.getRange(row, 1, 1, head.length).setFontWeight('normal').setFontColor('#1a1a1a').setBackground(null)
    .setWrap(true).setVerticalAlignment('top').setFontSize(10)
  sh.getRange(row, 2).setNumberFormat('d mmm yyyy, h:mm am/pm')
  sh.getRange(row, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).build()).setFontWeight('bold')
  sh.getRange(row, 3).setFontWeight('bold')
  const send = head.indexOf(label('sendEmail'))
  if (send >= 0) sh.getRange(row, send + 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(Object.keys(LATER), true).build())
  sh.setRowHeight(row, 64)
}

// Run once from the editor: rebuilds the Orders tab in the readable layout, keeping every order.
function tidyOrders() {
  const sh = ordersSheet()
  const rng = sh.getLastRow() > 1 ? sh.getDataRange() : null
  const vals = rng ? rng.getValues() : [[]], fx = rng ? rng.getFormulas() : [[]]
  const old = vals[0].map(h => (ORDER_COLS.filter(c => c[1] === h)[0] || [h])[0])
  const orders = vals.slice(1).map((r, n) => { const o = {}; old.forEach((k, i) => { const m = /HYPERLINK\("([^"]+)"/.exec(fx[n + 1][i] || ''); o[k] = m ? m[1] : r[i] }); return o })
    .filter(o => Object.keys(o).some(k => o[k] !== '')).map(shapeOrder)
  orders.sort((a, b) => new Date(b.received) - new Date(a.received))
  sh.clear(); sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).clearDataValidations()
  sh.getBandings().forEach(b => b.remove())
  const head = headers(sh, [].concat.apply([], orders.map(o => Object.keys(o).filter(k => SKIP.indexOf(k) < 0))))
  orders.forEach((o, i) => { sh.getRange(i + 2, 1, 1, head.length).setValues([head.map(h => cell(o, h))]); styleRow(sh, i + 2, head) })
  styleOrders(sh, head)
}
function styleOrders(sh, head) {
  sh.getRange(1, 1, 1, head.length).setBackground('#111111').setFontColor('#ffffff').setFontWeight('bold')
    .setFontSize(10).setVerticalAlignment('middle').setWrap(true)
  sh.setRowHeight(1, 36); sh.setFrozenRows(1); sh.setFrozenColumns(3)
  head.forEach((h, i) => { const c = ORDER_COLS.filter(c => c[1] === h)[0]; sh.setColumnWidth(i + 1, c ? c[2] : 160) })
  colourRules(sh, head)
  const ss = SpreadsheetApp.getActiveSpreadsheet()
  ss.setActiveSheet(sh); ss.moveActiveSheet(1)
}
function colourRules(sh, head) {
  const st = sh.getRange('A2:A1000'), pay = sh.getRange(2, head.indexOf('Payment') + 1, 999, 1)
  const rule = (r, t, bg, fg) => SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith(t).setBackground(bg).setFontColor(fg).setRanges([r]).build()
  sh.setConditionalFormatRules([
    rule(st, 'New', '#FDE7C8', '#7A4300'), rule(st, 'Making it', '#DCE8FB', '#163E7A'), rule(st, 'Preview sent', '#EADCF8', '#4B2380'),
    rule(st, 'Changes', '#FBE0E6', '#7A1F35'), rule(st, 'Live', '#D8F0DE', '#1D5B2D'), rule(st, 'Refunded', '#E6E6E6', '#555555'),
    rule(pay, '✓', '#D8F0DE', '#1D5B2D'), rule(pay, '⚠', '#FBE0E6', '#7A1F35'), rule(pay, 'PREVIEW', '#E6E6E6', '#555555')])
}

// The order email: one tidy card that reads well on a phone.
function notifyOrder(row) {
  if (!OWNER_EMAIL) return
  const r = shapeOrder(row)
  const esc = v => String(v == null ? '' : v).replace(/^'/, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')
  const keys = ORDER_COLS.map(c => c[0]).filter(k => ['status', 'received', 'couple', 'sessionId'].indexOf(k) < 0 && r[k])
  const rows = keys.map(k => '<tr><td style="padding:8px 12px 8px 0;color:#777;font:11px/1.4 Arial;text-transform:uppercase;letter-spacing:.08em;vertical-align:top;white-space:nowrap">' + label(k) +
    '</td><td style="padding:8px 0;font:14px/1.5 Georgia;color:#111">' + (k === 'photos' ? '<a href="' + esc(r[k]) + '">Open photos in Drive</a>' : esc(r[k])) + '</td></tr>').join('')
  const html = '<div style="max-width:560px;margin:auto;padding:24px;background:#EFEDE9"><p style="font:700 11px Arial;letter-spacing:.3em;margin:0 0 4px">VOWERIE · NEW ORDER</p>' +
    '<h1 style="font:300 30px/1.2 Georgia;margin:0 0 6px">' + esc(r.couple) + '</h1><p style="font:14px Arial;color:#555;margin:0 0 18px">' + esc(r.planName) + ' · ' + esc(r.payCheck || 'payment not checked') + '</p>' +
    '<table style="width:100%;border-collapse:collapse;background:#fff;padding:12px">' + rows + '</table>' +
    '<p style="font:12px Arial;color:#777">Open the Sheet: ' + SpreadsheetApp.getActiveSpreadsheet().getUrl() + '</p></div>'
  MailApp.sendEmail({ to: OWNER_EMAIL, subject: 'New order: ' + r.couple + ' · ' + (r.planName || ''), htmlBody: html, body: keys.map(k => label(k) + ': ' + r[k]).join('\n'), replyTo: EMAIL.test(row.email || '') ? row.email : OWNER_EMAIL })
}

function notify(subject, obj) {
  if (!OWNER_EMAIL) return
  if (MailApp.getRemainingDailyQuota() <= 20) return // the last 20 of the day are for couples; the Sheet still has it
  const body = Object.keys(obj).map(k => k + ': ' + obj[k]).join('\n').slice(0, 20000)
  MailApp.sendEmail({ to: OWNER_EMAIL, subject: String(subject).slice(0, 200), body: body, replyTo: EMAIL.test(obj.email || '') ? obj.email : OWNER_EMAIL })
}

function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON) }


// ---------- Confirmation email to the couple (like a shop's order confirmation) ----------
const REPLY_TO = 'hello@vowerie.com'
const RUSH_DAYS = 3 // working days from the form to the preview, for couples who bought rush delivery
const PLAN_INFO = { dfy: { rounds: 2, days: 7 }, sig: { rounds: 3, days: 7 }, cus: { rounds: 4, days: 0 } }

function confirmCouple(row) {
  const to = String(row.email || '').trim()
  if (!EMAIL.test(to)) return
  mailCouple(Object.assign({ to: to, name: 'Vowerie', replyTo: REPLY_TO }, orderMail(row)))
  markSent(row.orderId)
}
function orderMail(row) {
  const r = shapeOrder(row), info = PLAN_INFO[row.plan] || PLAN_INFO.dfy, rush = !!parseExtras(row.extras, row.plan).rush
  const preview = String(row.payCheck || '').indexOf('PREVIEW') === 0
  const esc = v => String(v == null ? '' : v).replace(/^'/, '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const tz = Session.getScriptTimeZone()
  const by = info.days ? Utilities.formatDate(workingDaysFrom(new Date(), rush ? RUSH_DAYS : info.days), tz, 'EEEE d MMMM') : ''
  const steps = row.plan === 'cus' ? [
      'Within 2 working days we’ll email you a plan of your scenes, made from your form. You reply with your thoughts, and there’s no call to book.',
      'We paint your venue from scratch and animate it scene by scene. This takes about 4–6 weeks.',
      'You review your private preview and tell us what to change. Your plan includes ' + info.rounds + ' rounds.',
      'We switch it live, and you share one link with every guest.']
    : [
      'We start painting and building your site in ' + (r.scene || 'your scene') + ' today.',
      'Your private preview arrives by email within ' + (rush ? RUSH_DAYS : '5–7') + ' working days, by ' + by + ' at the latest.',
      'You tell us what to change. Your plan includes ' + info.rounds + ' rounds, and small updates like a new time or hotel are always free.',
      'We switch it live, and you share one link with every guest.']
  const line = (k, v) => v ? '<tr><td style="width:96px;padding:9px 14px 9px 0;color:#5E5753;font:11px/1.4 Arial;text-transform:uppercase;letter-spacing:.14em;white-space:nowrap;vertical-align:top">' + k + '</td><td style="padding:9px 0;font:15px/1.5 Georgia;color:#0F0D0C">' + esc(v) + '</td></tr>' : ''
  const html = '<div style="background:#EFEDE9;padding:32px 16px"><div style="max-width:560px;margin:auto">' +
    '<p style="font:700 12px Arial;letter-spacing:.32em;margin:0 0 28px;color:#0F0D0C">VOWERIE</p>' +
    '<h1 style="font:300 34px/1.15 Georgia;margin:0 0 10px;color:#0F0D0C">Thank you, ' + esc(r.couple) + '</h1>' +
    '<p style="font:italic 300 19px/1.5 Georgia;margin:0 0 24px;color:#1A1716">Your wedding has begun. We have your details and photos, and your painted invitation is now in the making.</p>' +
    '<p style="font:700 11px Arial;letter-spacing:.24em;margin:0 0 10px;color:#5E5753">WHAT HAPPENS NEXT</p>' +
    '<ol style="margin:0 0 26px;padding-left:20px;font:15px/1.6 Arial;color:#1A1716">' + steps.map(x => '<li style="margin:0 0 8px">' + esc(x) + '</li>').join('') + '</ol>' +
    '<p style="font:700 11px Arial;letter-spacing:.24em;margin:0 0 6px;color:#5E5753">YOUR ORDER</p>' +
    '<table style="width:100%;border-collapse:separate;border-spacing:0;background:#F8F6F2;border:1px solid #D6D1CA;padding:6px 16px;margin:0 0 22px"><tbody>' +
      line('Order', row.orderId) + line('Plan', r.planName) + line('Scene', r.scene) + line('Wedding', [niceDate(r.date), r.venue].filter(String).join(' · ')) +
      line('Paid', preview ? 'Preview test, nothing charged' : row.paidAmount || '') +
      line('Date', Utilities.formatDate(new Date(), tz, 'd MMMM yyyy')) +
    '</tbody></table>' +
    '<p style="font:14px/1.6 Arial;color:#1A1716;margin:0 0 8px">Stripe has also emailed you a receipt for your payment.</p>' +
    '<p style="font:14px/1.6 Arial;color:#1A1716;margin:0 0 28px">Questions, or something to add? Just reply to this email.</p>' +
    '<p style="font:italic 300 18px Georgia;margin:0 0 28px;color:#0F0D0C">With love,<br>Vowerie</p>' +
    '<p style="font:12px/1.6 Arial;color:#8C837D;margin:0;border-top:1px solid #D6D1CA;padding-top:14px">vowerie.com · <a style="color:#8C837D" href="https://vowerie.com/terms/">Terms</a> · <a style="color:#8C837D" href="https://vowerie.com/refunds/">Refund policy</a> · <a style="color:#8C837D" href="https://vowerie.com/privacy/">Privacy</a></p>' +
    '</div></div>'
  const text = 'Thank you, ' + r.couple + '\n\nWe have your details and photos, and your painted invitation is now in the making.\n\nWhat happens next:\n' +
    steps.map((x, i) => (i + 1) + '. ' + x).join('\n') + '\n\nOrder ' + row.orderId + ' · ' + r.planName + ' · ' + (r.scene || '') +
    '\n\nQuestions? Just reply to this email.\n\nWith love,\nVowerie\nvowerie.com'
  return { subject: (preview ? '[Preview] ' : '') + 'Your Vowerie order is in the making · ' + r.couple, htmlBody: html, body: text }
}
function niceDate(v) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '')); return m ? Utilities.formatDate(new Date(+m[1], m[2] - 1, +m[3]), Session.getScriptTimeZone(), 'd MMMM yyyy') : v }
function workingDaysFrom(d, n) { const x = new Date(d); while (n > 0) { x.setDate(x.getDate() + 1); if (x.getDay() % 6) n-- } return x }
function markSent(orderId) {
  const sh = ordersSheet(), head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
  const id = head.indexOf(label('orderId')), c = head.indexOf(label('confirmSent'))
  if (id < 0 || c < 0 || sh.getLastRow() < 2) return
  const ids = sh.getRange(2, id + 1, Math.min(sh.getLastRow() - 1, 50), 1).getValues()
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(orderId)) { sh.getRange(i + 2, c + 1).setValue(new Date()); return }
}

// ---------- Quiz email: the couple's match, sent only when they ask for it at the end of the quiz ----------
// Prices are written here as well as in assets/site.js: change both together.
const MATCH_PLANS = { dfy: ['Essential', 199], sig: ['Premium', 349], cus: ['Custom', 799] }
const MATCH_SCENES = {
  villa: { name: 'The Villa', page: 'the-villa', img: 'villa', demo: 'https://vowerie-villa.pages.dev', line: 'Gates that swing open, a cypress avenue, a ballroom and a candlelit terrace.' },
  mustique: { name: 'The Pearl Beach', page: 'the-pearl-beach', img: 'pearl-beach', demo: 'https://vowerie-pearl-beach.pages.dev', line: 'Island light, sea shells and a pearl that opens at dawn.' },
  amalfi: { name: 'The Amalfi', page: 'the-amalfi', img: 'amalfi', demo: 'https://vowerie-amalfi.pages.dev', line: 'Lemon groves, a boat into the harbour and a rose arbour above the sea.' },
  cathedral: { name: 'The Cathedral', page: 'the-cathedral', img: 'cathedral', demo: 'https://vowerie-cathedral.pages.dev', line: 'A cypress lane, a frescoed aisle under chandeliers and dinner by candlelight in the garden.' },
  atelier: { name: 'Custom', page: 'custom', img: 'atelier', demo: 'https://vowerie-villa.pages.dev', line: 'Your own venue, painted from scratch and animated scene by scene.' }
}
const MAIL_RESERVE = 40 // Gmail allows about 100 emails a day: always keep this many for orders

function emailMatch(p) {
  const m = /^quiz:(villa|mustique|amalfi|cathedral|atelier):(dfy|sig|cus)$/.exec(String(p.tag || '')), to = String(p.email || '').trim().toLowerCase()
  if (!m || to.length > 200 || !/^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(to)) return
  const cache = CacheService.getScriptCache(), key = 'match:' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, to))
  if (cache.get(key) || MailApp.getRemainingDailyQuota() <= MAIL_RESERVE) return
  const mail = matchEmail(m[1], m[2])
  mailCouple({ to: to, subject: mail.subject, htmlBody: mail.html, body: mail.text, name: 'Vowerie', replyTo: REPLY_TO })
  cache.put(key, '1', 21600) // one email per address every 6 hours
}

function matchEmail(sceneKey, planKey) {
  const s = MATCH_SCENES[sceneKey], custom = sceneKey === 'atelier', plan = MATCH_PLANS[planKey]
  const page = 'https://vowerie.com/shop/' + s.page + '/' + (custom ? '' : '?plan=' + planKey)
  const title = custom ? 'Your venue, painted' : 'Your scene is ' + s.name
  const demo = custom ? 'See The Villa move' : 'Open the full invitation'
  const demoLine = custom ? 'This is a finished Vowerie invitation. Yours would open on your own venue.' : 'Open it on your phone, then send this email to the person you’re marrying.'
  const when = custom
    ? [['7–9 months before', 'Book, so there’s time to paint your venue (4–6 weeks).'], ['5–6 months before', 'Review your private preview together.'], ['3–4 months before', 'Send your link, if guests are travelling.'], ['6–8 weeks before', 'Send your link, if everyone is local.']]
    : [['4–5 months before', 'Book, if guests are travelling. For a local wedding, 3 months is comfortable.'], ['A week or so later', 'Your private preview arrives within 5–7 working days.'], ['3–4 months before', 'Send your link, if guests are travelling.'], ['6–8 weeks before', 'Send your link, if everyone is local.']]
  const ready = custom ? ['Your names and date', 'Your venue’s name, and any photos of it', 'Three words for how the day should feel']
    : ['Your names, date and venue', 'A few favourite photos of you both', 'The day’s timings, and hotels for guests']
  const head = x => '<p style="font:700 11px Arial;letter-spacing:.24em;margin:0 0 10px;color:#5E5753">' + x + '</p>'
  const html = '<div style="background:#EFEDE9;padding:32px 16px"><div style="max-width:560px;margin:auto">' +
    '<p style="font:700 12px Arial;letter-spacing:.32em;margin:0 0 24px;color:#0F0D0C">VOWERIE</p>' +
    '<a href="' + page + '"><img src="https://vowerie.com/assets/og/' + s.img + '.jpg" alt="' + s.name + ', a painted scene" width="560" style="display:block;width:100%;height:auto;border:0;margin:0 0 26px"></a>' +
    '<h1 style="font:300 34px/1.15 Georgia;margin:0 0 10px;color:#0F0D0C">' + title + '</h1>' +
    '<p style="font:italic 300 19px/1.5 Georgia;margin:0 0 24px;color:#1A1716">' + s.line + '</p>' +
    '<a href="' + s.demo + '" style="display:inline-block;background:#0F0D0C;color:#ffffff;text-decoration:none;font:15px/1 Arial;padding:17px 28px;border-radius:99px">' + demo + '</a>' +
    '<p style="font:14px/1.6 Arial;color:#5E5753;margin:12px 0 30px">' + demoLine + '</p>' +
    head('WHEN TO DO WHAT') +
    '<table style="width:100%;border-collapse:collapse;margin:0 0 28px"><tbody>' + when.map(w => '<tr><td style="width:128px;padding:10px 14px 10px 0;border-top:1px solid #D6D1CA;font:14px/1.5 Georgia;color:#0F0D0C;vertical-align:top">' + w[0] + '</td><td style="padding:10px 0;border-top:1px solid #D6D1CA;font:14px/1.5 Arial;color:#1A1716;vertical-align:top">' + w[1] + '</td></tr>').join('') + '</tbody></table>' +
    head('WHAT TO HAVE READY') +
    '<ul style="margin:0 0 28px;padding-left:20px;font:15px/1.6 Arial;color:#1A1716">' + ready.map(x => '<li style="margin:0 0 4px">' + x + '</li>').join('') + '</ul>' +
    head('YOUR PLAN') +
    '<p style="font:15px/1.6 Arial;color:#1A1716;margin:0 0 14px"><b>' + plan[0] + ', US$' + plan[1] + '.</b> One payment, no subscription. This is the founding price for our first 10 couples.</p>' +
    '<p style="margin:0 0 30px"><a href="' + page + '" style="font:15px/1.5 Arial;color:#0F0D0C">See ' + (custom ? 'how Custom works' : s.name + ' and book') + '</a></p>' +
    '<p style="font:14px/1.6 Arial;color:#1A1716;margin:0 0 24px">Not sure it’s the one? Reply and tell us about your day. We’ll help you choose.</p>' +
    '<p style="font:italic 300 18px Georgia;margin:0 0 28px;color:#0F0D0C">With love,<br>Vowerie</p>' +
    '<p style="font:12px/1.6 Arial;color:#6F6761;margin:0;border-top:1px solid #D6D1CA;padding-top:14px">You asked for this at the end of our quiz. Don’t want to hear from us again? Reply “stop”. · <a style="color:#6F6761" href="https://vowerie.com/privacy/">Privacy</a></p>' +
    '</div></div>'
  const text = title + '\n\n' + s.line + '\n\n' + demo + ': ' + s.demo + '\n' + demoLine + '\n\nWhen to do what:\n' + when.map(w => '- ' + w[0] + ': ' + w[1]).join('\n') +
    '\n\nWhat to have ready:\n' + ready.map(x => '- ' + x).join('\n') + '\n\nYour plan: ' + plan[0] + ', US$' + plan[1] + '. One payment, no subscription.\n' + page +
    '\n\nNot sure it’s the one? Reply and tell us about your day.\n\nWith love,\nVowerie\n\nYou asked for this at the end of our quiz. Reply “stop” and we won’t write again.'
  return { subject: custom ? 'Your venue, painted' : 'Your scene: ' + s.name, html: html, text: text }
}

// ---------- Paid, but the order form hasn't arrived ----------
// Run followUp every 15 minutes with a time-driven trigger (Apps Script > Triggers > Add trigger).
// It keeps a "Waiting for form" tab with one row per couple. Type "stop" in Stop to end the emails,
// or "refunded" to end them and send the refund email (refunds made in Stripe are noticed by themselves, see refunds()).
const WAIT_TAB = 'Waiting for form'
const WAIT_HEAD = ['Paid seen', 'Email', 'Plan', 'Amount', 'Email 1', 'Email 2', 'Email 3', 'Form received', 'Stop', 'Problem', 'Session']
const MINUTE = 60000, DAY = 864e5
const WAIT_AFTER = [0, 2 * DAY, 5 * DAY] // since the payment was first seen: the first one goes straight away

function followUp() {
  const errors = []
  ;[refunds, waitingForForm, laterEmails, boardLink].forEach(f => { try { f() } catch (err) { errors.push(f.name + ': ' + err) } }) // one failing never stops the other
  if (errors.length) throw new Error(errors.join(' | ')) // Google then emails us a daily summary
}

function waitingForForm() {
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(5000)) return // busy saving an order: the next run catches up
  try {
    const sh = waitSheet(), now = Date.now(), known = {}
    if (sh.getLastRow() > 1) sh.getRange(2, 11, sh.getLastRow() - 1, 1).getValues().forEach(r => { known[r[0]] = true })
    paidSessions(now - 8 * DAY).forEach(s => {
      if (known[s.id] || sessionUsed(s.id)) return
      sh.appendRow([new Date(now), "'" + s.email, s.plan, s.amount, '', '', '', '', '', '', s.id])
    })
    if (sh.getLastRow() < 2) return
    sh.getRange(2, 1, sh.getLastRow() - 1, WAIT_HEAD.length).getValues().forEach((r, i) => waitStep(sh, i + 2, r, now))
  } finally { lock.releaseLock() }
}

// Sends one couple the next email they are due, if any
function waitStep(sh, row, r, now) {
  const set = (col, v) => sh.getRange(row, col).setValue(v)
  if (NEW_EMAILS && /^refunded$/i.test(String(r[8]).trim()) && MailApp.getRemainingDailyQuota() >= 5) {
    set(9, 'refunded, emailed ' + Utilities.formatDate(new Date(now), Session.getScriptTimeZone(), 'd MMM yyyy')) // written first, so it can never go twice
    try { sendWait(String(r[1]).replace(/^'/, ''), laterEmail({ key: 'refund', plan: r[2], couple: '' })) }
    catch (err) { set(10, String(err)); notify('Refund email failed', { email: r[1], error: String(err) }) }
    return
  }
  if (r[7] || String(r[8]).trim()) return
  if (sessionUsed(r[10])) return set(8, new Date())
  const n = r[4] ? r[5] ? r[6] ? 3 : 2 : 1 : 0 // how many have gone out
  if (n > 2 || now - new Date(r[0]).getTime() < WAIT_AFTER[n]) return
  if (n && now - new Date(r[3 + n]).getTime() < DAY) return // never two within a day, even after an outage
  if (MailApp.getRemainingDailyQuota() < 5) return
  const to = String(r[1]).replace(/^'/, '')
  try {
    sendWait(to, waitEmail(n, r[2], r[10]))
    set(5 + n, new Date())
  } catch (err) {
    if (!r[9]) { set(10, String(err)); notify('A couple paid, but our email to them failed', { email: to, plan: PLAN_LABEL[r[2]] || r[2], error: String(err) }) }
    return
  }
  if (n === 2) notify('Paid 5 days ago, no order form yet: ' + to, { email: to, plan: PLAN_LABEL[r[2]] || r[2], paid: r[3], next: 'They have had all three emails. Please write to them yourself.' })
}

// ---------- Refunds made in Stripe ----------
// Needs "Charges and Refunds: Read" on the Stripe key; without it this does nothing and Stop / Status are set by hand.
// Half the payment or more counts as a cancelled order (fees are kept back). Smaller refunds, like one extra, change nothing.
function refunds() {
  const props = PropertiesService.getScriptProperties(), key = props.getProperty('STRIPE_KEY') || ''
  if (!/^(rk|sk)_live_/.test(key)) return
  const ask = path => {
    const r = UrlFetchApp.fetch('https://api.stripe.com/v1/' + path, { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true })
    if (r.getResponseCode() === 401 || r.getResponseCode() === 403) return null
    if (r.getResponseCode() !== 200) throw new Error('Stripe answered ' + r.getResponseCode() + ' about refunds')
    return JSON.parse(r.getContentText()).data
  }
  const list = ask('refunds?limit=100&created%5Bgte%5D=' + Math.floor((Date.now() - 40 * DAY) / 1000))
  if (!list) return
  const back = {}, done = JSON.parse(props.getProperty('REFUNDS_SEEN') || '{}')
  list.forEach(x => { if (x.payment_intent && (x.status === 'succeeded' || x.status === 'pending')) back[x.payment_intent] = (back[x.payment_intent] || 0) + x.amount })
  const fresh = Object.keys(back).filter(pi => done[pi] !== back[pi])
  if (!fresh.length) return
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(5000)) return
  try {
    fresh.forEach(pi => {
      const s = (ask('checkout/sessions?limit=1&payment_intent=' + encodeURIComponent(pi) + '&expand%5B%5D=data.line_items') || [])[0]
      if (s && back[pi] * 2 >= (s.amount_total || 0)) markRefunded(s)
    })
    const keep = {}
    Object.keys(back).forEach(pi => { keep[pi] = back[pi] })
    props.setProperty('REFUNDS_SEEN', JSON.stringify(keep))
  } finally { lock.releaseLock() }
}
function markRefunded(s) {
  const o = ordersSheet()
  if (o.getLastRow() > 1) {
    const all = o.getRange(1, 1, o.getLastRow(), o.getLastColumn()).getValues(), sid = all[0].indexOf(label('sessionId')), st = all[0].indexOf(label('status'))
    const at = sid < 0 ? -1 : all.findIndex((r, i) => i && r[sid] === s.id)
    if (at > 0) return o.getRange(at + 1, st + 1).setValue('Refunded') // laterEmails() sends the email
  }
  const plan = planOf(((s.line_items && s.line_items.data) || []).map(i => i.description || '')), email = (s.customer_details && s.customer_details.email) || ''
  if (!plan || !email) return // not one of our plans
  const sh = waitSheet(), n = sh.getLastRow() < 2 ? -1 : sh.getRange(2, 11, sh.getLastRow() - 1, 1).getValues().findIndex(r => r[0] === s.id)
  if (n < 0) return sh.appendRow([new Date(), "'" + email, plan, String(s.currency || '').toUpperCase() + ' ' + ((s.amount_total || 0) / 100).toFixed(2), '', '', '', '', 'refunded', '', s.id])
  if (!/^refunded/i.test(String(sh.getRange(n + 2, 9).getValues()[0][0]))) sh.getRange(n + 2, 9).setValue('refunded')
}

// Emails to couples. With a RESEND_KEY script property they go out as hello@vowerie.com, signed by our own domain,
// which keeps them out of spam. Without it, or if Resend refuses, Gmail sends them so nobody is left without one.
function mailCouple(m) {
  const key = PropertiesService.getScriptProperties().getProperty('RESEND_KEY')
  if (key) {
    try {
      const res = UrlFetchApp.fetch('https://api.resend.com/emails', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true,
        payload: JSON.stringify({ from: 'Vowerie <hello@vowerie.com>', to: [m.to], reply_to: m.replyTo, subject: m.subject, html: m.htmlBody, text: m.body }) })
      if (res.getResponseCode() < 300) return
      console.error('Resend refused: ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300))
    } catch (err) { console.error(err) }
  }
  MailApp.sendEmail(m)
}
function sendWait(to, m) { mailCouple({ to: to, subject: m.subject, htmlBody: m.html, body: m.text, name: 'Vowerie', replyTo: REPLY_TO }) }

// The order page calls this as soon as Stripe sends a couple back, so our first email is on its way within seconds.
// Once per payment, only to the address they paid with. If they close the page too soon, followUp() sends it instead.
function welcome(sid) {
  if (isPreview(sid)) { const m = waitEmail(0, 'dfy', sid); m.subject = '[Preview] ' + m.subject; sendWait(OWNER_EMAIL, m); return { sent: true, email: OWNER_EMAIL } }
  const v = verify(sid)
  if (!v.paid || !v.plan || !EMAIL.test(v.email)) return { sent: false }
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(8000)) return { sent: false }
  try {
    if (sessionUsed(sid)) return { sent: false }
    const sh = waitSheet(), now = Date.now(), find = () => sh.getLastRow() < 2 ? -1 : sh.getRange(2, 11, sh.getLastRow() - 1, 1).getValues().findIndex(r => r[0] === sid)
    if (find() < 0) sh.appendRow([new Date(now), "'" + v.email, v.plan, v.amount, '', '', '', '', '', '', sid])
    const row = find() + 2, read = () => sh.getRange(row, 1, 1, WAIT_HEAD.length).getValues()[0]
    if (!read()[4]) waitStep(sh, row, read(), now)
    return { sent: !!read()[4], email: v.email }
  } finally { lock.releaseLock() }
}

const PLAN_LABEL = { dfy: 'Essential', sig: 'Premium', cus: 'Custom' }

function waitSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet()
  let sh = ss.getSheetByName(WAIT_TAB)
  if (!sh) { sh = ss.insertSheet(WAIT_TAB); sh.appendRow(WAIT_HEAD); sh.setFrozenRows(1); sh.getRange(1, 1, 1, WAIT_HEAD.length).setFontWeight('bold') }
  return sh
}

// Every real, paid checkout for one of our plans since a moment in time
function paidSessions(since) {
  const key = PropertiesService.getScriptProperties().getProperty('STRIPE_KEY') || ''
  if (!/^(rk|sk)_live_/.test(key)) return []
  const out = []
  let after = ''
  for (let page = 0; page < 10; page++) {
    const r = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions?limit=100&status=complete&created%5Bgte%5D=' + Math.floor(since / 1000) +
      '&expand%5B%5D=data.line_items' + (after ? '&starting_after=' + after : ''), { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true })
    if (r.getResponseCode() !== 200) throw new Error('Stripe answered ' + r.getResponseCode() + ' when listing payments')
    const j = JSON.parse(r.getContentText())
    j.data.forEach(s => {
      const plan = planOf(((s.line_items && s.line_items.data) || []).map(i => i.description || '')), email = (s.customer_details && s.customer_details.email) || ''
      if (s.payment_status === 'paid' && plan && email) out.push({ id: s.id, email: email, plan: plan, amount: String(s.currency || '').toUpperCase() + ' ' + ((s.amount_total || 0) / 100).toFixed(2) })
    })
    if (!j.has_more || !j.data.length) break
    after = j.data[j.data.length - 1].id
  }
  return out
}

function waitEmail(n, plan, sid) {
  const url = 'https://vowerie.com/order/?plan=' + plan + '&session_id=' + encodeURIComponent(sid)
  const custom = plan === 'cus', name = PLAN_LABEL[plan]
  const start = custom ? 'Once they arrive, we’ll email you a plan of your scenes within 2 working days. There’s no call to book.' : 'Once they arrive, we start painting. Your private preview follows within 5–7 working days, or 3 with rush delivery.'
  const m = [
    { subject: 'We’ve got your payment. One small step left', title: 'Thank you. Now, tell us about your day', lead: 'Your payment for Vowerie ' + name + ' has arrived.',
      body: 'We just need your details to begin. ' + start, ready: true, end: 'Already sending it? Lovely, there’s nothing else to do.' },
    { subject: 'Your invitation is waiting for your details', title: 'We’re ready when you are', lead: 'We’re looking forward to starting your invitation.',
      body: 'We haven’t received your details yet. ' + start, ready: true, end: 'Missing something? Send what you have, and reply to us with the rest later.' },
    { subject: 'Can we help with your details?', title: 'Can we help?', lead: 'Your booking is safe with us.',
      body: 'We still don’t have your details, so we can’t begin yet. If the form gave you trouble, or your plans have changed, just reply and tell us.', ready: false, end: 'This is our last automatic reminder. From here, a real person will write to you.' }][n]
  const ready = custom ? ['Your names and date', 'Your venue’s name, and any photos of it', 'Three words for how the day should feel']
    : ['Your names, date and venue', 'A few favourite photos of you both', 'The day’s timings, and hotels for guests']
  const html = '<div style="background:#EFEDE9;padding:32px 16px"><div style="max-width:560px;margin:auto">' +
    '<p style="font:700 12px Arial;letter-spacing:.32em;margin:0 0 28px;color:#0F0D0C">VOWERIE</p>' +
    '<h1 style="font:300 34px/1.15 Georgia;margin:0 0 10px;color:#0F0D0C">' + m.title + '</h1>' +
    '<p style="font:italic 300 19px/1.5 Georgia;margin:0 0 18px;color:#1A1716">' + m.lead + '</p>' +
    '<p style="font:15px/1.6 Arial;margin:0 0 24px;color:#1A1716">' + m.body + '</p>' +
    '<p style="margin:0 0 30px"><a href="' + url.replace(/&/g, '&amp;') + '" style="display:inline-block;background:#0F0D0C;color:#ffffff;text-decoration:none;font:15px/1 Arial;padding:17px 28px;border-radius:99px">Fill in your details</a></p>' +
    (m.ready ? '<p style="font:700 11px Arial;letter-spacing:.24em;margin:0 0 10px;color:#5E5753">WHAT TO HAVE READY</p><ul style="margin:0 0 26px;padding-left:20px;font:15px/1.6 Arial;color:#1A1716">' +
      ready.map(x => '<li style="margin:0 0 4px">' + x + '</li>').join('') + '</ul>' : '') +
    '<p style="font:14px/1.6 Arial;color:#1A1716;margin:0 0 24px">' + m.end + '</p>' +
    '<p style="font:italic 300 18px Georgia;margin:0 0 28px;color:#0F0D0C">With love,<br>Vowerie</p>' +
    '<p style="font:12px/1.6 Arial;color:#6F6761;margin:0;border-top:1px solid #D6D1CA;padding-top:14px">This link is only for your booking, so please don’t share it. · <a style="color:#6F6761" href="https://vowerie.com/refunds/">Refund policy</a> · <a style="color:#6F6761" href="https://vowerie.com/privacy/">Privacy</a></p>' +
    '</div></div>'
  const text = m.title + '\n\n' + m.lead + '\n\n' + m.body + '\n\nFill in your details: ' + url + (m.ready ? '\n\nWhat to have ready:\n' + ready.map(x => '- ' + x).join('\n') : '') + '\n\n' + m.end + '\n\nWith love,\nVowerie'
  return { subject: m.subject, html: html, text: text }
}

// ---------- Emails after the order: preview ready, changes done, you're live, thank you, 12-month notice ----------
// In Orders, fill in the link and pick the email under "Send email". followUp sends it within 5 minutes, so there is a little
// time to change your mind. The thank you and the 12-month notice go by themselves, to Live orders only.
// false = the refund email, the two nudges and the Google Sheet part of "You're live" are written but never sent.
const NEW_EMAILS = false
const NUDGE_AFTER = [5, 14], NUDGE_ALERT = 21, CLOSE_AFTER = 60 // days since the couple last got their preview, with no answer
const LATER = {
  'Preview ready': { key: 'preview', needs: ['previewLink'], status: 'Preview sent' },
  'Changes done': { key: 'changes', needs: ['previewLink'], status: 'Preview sent' },
  'You’re live': { key: 'live', needs: ['siteLink', 'dashLink'].concat(NEW_EMAILS ? ['sheetLink'] : []), status: 'Live' }
}
const THANKS_AFTER = 14, NOTICE_BEFORE = 30 // days after the wedding, days before the 12 months end

// Adds the columns for these emails beside the couple's name, once.
function laterColumns(sh) {
  let head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
  const miss = ['sendEmail', 'previewLink', 'siteLink', 'guestLinks', 'dashLink', 'sheetLink', 'liveSince', 'emailLog'].filter(k => head.indexOf(label(k)) < 0)
  if (!miss.length) return head
  const at = head.indexOf(label('couple')) + 1
  sh.insertColumnsAfter(at, miss.length)
  sh.getRange(1, at + 1, 1, miss.length).setValues([miss.map(label)])
  head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
  for (let row = 2; row <= sh.getLastRow(); row++) styleRow(sh, row, head)
  styleOrders(sh, head)
  return head
}

function laterEmails() {
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(5000)) return
  try {
    const sh = ordersSheet()
    if (sh.getLastRow() < 2) return
    const head = laterColumns(sh), now = new Date()
    sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues().forEach((r, i) => {
      const get = k => { const c = head.indexOf(label(k)); return c < 0 ? '' : r[c] }
      const set = (k, v) => sh.getRange(i + 2, head.indexOf(label(k)) + 1).setValue(v)
      const day = d => Utilities.formatDate(d, Session.getScriptTimeZone(), 'd MMM yyyy')
      const log = String(get('emailLog')), note = x => set('emailLog', (log ? log + '\n' : '') + x)
      const to = String(get('email')).replace(/^'/, '').trim(), status = get('status')
      const send = (name, o) => {
        const m = laterEmail(o)
        mailCouple({ to: to, subject: m.subject, htmlBody: m.html, body: m.text, name: 'Vowerie', replyTo: REPLY_TO })
        note(name + ' · ' + day(now))
      }
      const plan = planOf([String(get('planName'))]) || 'dfy', couple = String(get('couple')).replace(/^'/, '')
      const pick = LATER[get('sendEmail')]
      if (pick) {
        const missing = pick.needs.filter(k => !/^https:\/\/\S+$/.test(String(get(k)).trim())).map(label)
        if (status === 'Refunded') { set('sendEmail', ''); return note('NOT SENT: this order is refunded') }
        if (missing.length) { set('sendEmail', ''); return note('NOT SENT: add the ' + missing.join(' and the ') + ', then pick it again') }
        if (MailApp.getRemainingDailyQuota() < 5) return // tomorrow
        set('sendEmail', '') // cleared first, so a crash can never send it again and again
        const used = (log.match(/Changes done · /g) || []).length + 1
        try {
          send(get('sendEmail'), { key: pick.key, plan: plan, couple: couple, preview: String(get('previewLink')).trim(), site: String(get('siteLink')).trim(), dash: String(get('dashLink')).trim(), sheet: NEW_EMAILS ? String(get('sheetLink')).trim() : '', email: to, seats: plan !== 'dfy' || /seating/i.test(get('planName')), guests: String(get('guestLinks')), left: PLAN_INFO[plan].rounds - used })
        } catch (err) { note('NOT SENT: ' + err); return notify('Email to ' + couple + ' failed', { email: to, error: String(err) }) }
        set('status', pick.status)
        if (pick.key === 'live' && !get('liveSince')) set('liveSince', now)
        return
      }
      const real = String(get('payCheck')).indexOf('PREVIEW') !== 0 && MailApp.getRemainingDailyQuota() >= 5
      if (NEW_EMAILS && real && status === 'Refunded' && log.indexOf('Refund · ') < 0) {
        note('Refund · ' + day(now)) // written first, so it can never go twice
        try { sendWait(to, laterEmail({ key: 'refund', plan: plan, couple: couple })) }
        catch (err) { notify('Refund email to ' + couple + ' failed', { email: to, error: String(err) }) }
        return
      }
      // no answer to the preview: two gentle nudges, then it's over to us. Any other Status ends them.
      if (NEW_EMAILS && real && status === 'Preview sent') {
        const lines = log.split('\n'), at = lines.reduce((k, l, n) => /^(Preview ready|Changes done) · /.test(l) ? n : k, -1), seen = at < 0 ? NaN : Date.parse(lines[at].split(' · ')[1])
        const since = lines.slice(at + 1).join('\n'), age = (now - seen) / DAY, has = x => since.indexOf(x) >= 0
        if (!(age >= 0)) return
        if (age >= CLOSE_AFTER) { if (!has('60 days · ')) { note('60 days · ' + day(now)); notify('No answer for 60 days: ' + couple, { couple: couple, email: to, next: 'Your terms let you close this order now. If they write later, pick it up again.' }) } return }
        if (age >= NUDGE_ALERT) { if (!has('No answer · ')) { note('No answer · ' + day(now)); notify('No answer to their preview for 3 weeks: ' + couple, { couple: couple, email: to, next: 'They have had both reminders. Please write to them yourself.' }) } return }
        const n = age >= NUDGE_AFTER[1] ? 1 : age >= NUDGE_AFTER[0] ? 0 : -1
        if (n < 0 || has('Nudge ' + (n + 1) + ' · ')) return
        note('Nudge ' + (n + 1) + ' · ' + day(now))
        try { sendWait(to, laterEmail({ key: 'nudge' + (n + 1), plan: plan, couple: couple, preview: String(get('previewLink')).trim() })) }
        catch (err) { notify('Reminder to ' + couple + ' failed', { email: to, error: String(err) }) }
        return
      }
      // the two that go by themselves
      const since = asDate(get('liveSince')), wedding = asDate(get('date'))
      if (status !== 'Live' || !since || String(get('payCheck')).indexOf('PREVIEW') === 0 || MailApp.getRemainingDailyQuota() < 5) return
      const thanksDue = wedding ? wedding.getTime() + THANKS_AFTER * DAY : 0
      if (thanksDue && now >= thanksDue && now < thanksDue + 60 * DAY && log.indexOf('Thank you · ') < 0) return send('Thank you', { key: 'thanks', plan: plan, couple: couple })
      const end = new Date(since); end.setFullYear(end.getFullYear() + 1)
      if (now >= end - NOTICE_BEFORE * DAY && log.indexOf('12-month notice') < 0) {
        if (wedding && wedding > now) { note('12-month notice held back · ' + day(now)); return notify('Don’t take this site down: ' + couple, { couple: couple, why: 'Their 12 months end on ' + day(end) + ', but the wedding is later. Please decide how long to keep it up.' }) }
        const down = new Date(Math.max(end.getTime(), now.getTime() + NOTICE_BEFORE * DAY)) // always a full 30 days' notice
        send('12-month notice', { key: 'notice', plan: plan, couple: couple, site: String(get('siteLink')).trim(), end: Utilities.formatDate(down, Session.getScriptTimeZone(), 'd MMMM yyyy') })
        notify('A site’s 12 months are ending: ' + couple, { couple: couple, link: get('siteLink'), 'can come down on': day(down), next: 'Take it down after that date, unless they ask to keep it.' })
      }
    })
  } finally { lock.releaseLock() }
}
function asDate(v) {
  if (v instanceof Date) return v
  const m = /^'?(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''))
  return m ? new Date(+m[1], m[2] - 1, +m[3]) : null
}

function laterEmail(o) {
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  const rounds = n => n === 1 ? '1 round' : n + ' rounds'
  const guests = String(o.guests || '').split('\n').map(x => /^(.*?)[:·\s]*(https:\/\/\S+)\s*$/.exec(x.trim())).filter(Boolean).map(m => [m[1] || 'Guest link', m[2]])
  const m = {
    preview: { subject: 'Your invitation is ready to see', title: 'Come and see it', lead: 'Your painted invitation is ready for the two of you.',
      body: ['This is your private preview. Open it on your phone, turn the sound on, and walk through it from beginning to end.'], button: ['Open your preview', o.preview],
      head: 'WHAT TO CHECK', list: ['Names, spelling, date and times', 'The venue, map and hotels', 'Your photos and your story', 'The RSVP questions and meals'],
      after: ['Send us everything you’d like to change in one reply. Your plan includes ' + rounds(PLAN_INFO[o.plan].rounds) + ' of changes.', 'Love it as it is? Reply “yes” and we’ll take it live.', 'Please don’t send this link to guests yet. Their link comes when you’re live.'] },
    changes: { subject: 'Your changes are in', title: 'Take another look', lead: 'We’ve made the changes you asked for.',
      body: ['It’s the same private link as before. If you still see the old version, refresh the page.'], button: ['See your changes', o.preview],
      after: ['Happy with it? Reply “yes” and we’ll take it live.', o.left > 0 ? 'Something else? Send it in one reply. You have ' + rounds(o.left) + ' of changes left.' : 'You’ve used the rounds of changes in your plan. Spotted a mistake, or a small detail like a new time? Tell us, and we’ll put it right for free.'] },
    live: { subject: 'You’re live', title: 'You’re live', lead: 'Your wedding begins the moment they open it.',
      body: [guests.length ? 'Your invitation is ready to send. Each group of guests has its own link, so everyone sees the right events.' : 'Your invitation is ready to send. Every guest uses the same link.'], button: ['Open your invitation', o.site],
      links: guests, head: 'BEFORE YOU SEND IT', list: ['Open the link on your own phone', 'Send one RSVP as a test, and check it on your dashboard', 'Then share it by WhatsApp, text or email'],
      dash: true, after: ['A new time or hotel? Reply to this email. Small updates are always free.', 'Your invitation stays online for 12 months from today.'] },
    nudge1: { subject: 'Have you had a look?', title: 'Have you had a look?', lead: 'Your painted invitation is waiting for you both.',
      body: ['We sent your private preview a few days ago and would love to know what you think.'], button: ['Open your preview', o.preview],
      after: ['Love it? Reply “yes” and we’ll take it live.', 'Something to change? Send it all in one reply.', 'Already answered? Then there’s nothing else to do.'] },
    nudge2: { subject: 'Shall we take it live?', title: 'Shall we take it live?', lead: 'Your invitation is nearly ready for your guests.',
      body: ['We haven’t heard from you since we sent your preview. Weddings are busy, so here’s the link again.'], button: ['Open your preview', o.preview],
      after: ['Reply “yes” to take it live, or tell us what you’d like to change.', 'Need more time? Just say so. If we don’t hear from you for 60 days we may close your order, but you can write to us and we’ll pick it up again.'] },
    refund: { subject: 'Your refund is on its way', title: 'Your refund is on its way', lead: 'We’re sorry this one didn’t work out.',
      body: ['We’ve sent your refund to the card you paid with. It usually shows up within 5–10 days.', 'If you cancelled your order, the payment and bank fees that aren’t returned to us have been taken off, as our refund policy explains.'],
      after: ['Your order is now closed, and we won’t send you any more reminders.', 'Something doesn’t look right? Reply to this email and we’ll help.', 'We wish you both a beautiful day.'] },
    thanks: { subject: 'How was it?', title: 'Congratulations, both of you', lead: 'Thank you for letting us be a small part of your day.',
      body: ['We hope it was everything you wanted.', 'We’re a small studio, and couples find us through the words of other couples. Would you reply with a line or two about how it felt to send your invitation, and what your guests said?'],
      after: ['If you’re happy for us to share it on our website, add “yes, you can share this” and we’ll use only your first names.', 'Your invitation is still online, so you can go back to it whenever you like.'] },
    notice: { subject: 'Your invitation comes down on ' + o.end, title: 'One last look', lead: 'Your invitation has been online for almost a year.',
      body: ['It’s due to come down on ' + o.end + '.'], button: ['Open your invitation', o.site],
      after: ['Would you like to keep it up longer? Reply before then and tell us.', 'If you’d like a copy of your guests’ replies and messages, reply and we’ll send it to you.'] }
  }[o.key]
  const p = x => '<p style="font:15px/1.6 Arial;margin:0 0 14px;color:#1A1716">' + esc(x) + '</p>'
  const cap = x => '<p style="font:700 11px Arial;letter-spacing:.24em;margin:26px 0 10px;color:#5E5753">' + x + '</p>'
  const url = u => '<a href="' + esc(u) + '" style="color:#0F0D0C;word-break:break-all">' + esc(u) + '</a>'
  const privateNote = 'Who’s coming, meals and allergies, all in one place. There’s no password, and it shows your guests’ names and allergies, so share this link only with people you trust, like your wedding planner.'
  const sheetNote = ['Every reply is also saved in your own Google Sheet. It opens when you’re signed in to Google as ' + o.email + '. Use another address for Google? Reply and tell us.']
    .concat(o.seats ? ['For seating, open the “Tables” tab and type each guest’s name and table. Guests can then find their table on your invitation.'] : [])
  const html = '<div style="background:#EFEDE9;padding:32px 16px"><div style="max-width:560px;margin:auto">' +
    '<p style="font:700 12px Arial;letter-spacing:.32em;margin:0 0 28px;color:#0F0D0C">VOWERIE</p>' +
    '<h1 style="font:300 34px/1.15 Georgia;margin:0 0 10px;color:#0F0D0C">' + esc(m.title) + '</h1>' +
    '<p style="font:italic 300 19px/1.5 Georgia;margin:0 0 20px;color:#1A1716">' + esc(m.lead) + '</p>' +
    (o.couple ? p('Dear ' + o.couple + ',') : '') + m.body.map(p).join('') +
    (m.button ? '<p style="margin:22px 0 26px"><a href="' + esc(m.button[1]) + '" style="display:inline-block;background:#0F0D0C;color:#ffffff;text-decoration:none;font:15px/1 Arial;padding:17px 28px;border-radius:99px">' + m.button[0] + '</a></p>' : '') +
    (m.links && m.links.length ? cap('YOUR GUEST LINKS') + m.links.map(l => '<p style="font:15px/1.6 Arial;margin:0 0 10px;color:#1A1716"><b>' + esc(l[0]) + '</b><br>' + url(l[1]) + '</p>').join('') : '') +
    (m.list ? cap(m.head) + '<ul style="margin:0 0 22px;padding-left:20px;font:15px/1.6 Arial;color:#1A1716">' + m.list.map(x => '<li style="margin:0 0 4px">' + esc(x) + '</li>').join('') + '</ul>' : '') +
    (m.dash ? cap('YOUR PRIVATE DASHBOARD') + p(privateNote) + '<p style="margin:0 0 24px"><a href="' + esc(o.dash) + '" style="display:inline-block;border:1px solid #0F0D0C;color:#0F0D0C;text-decoration:none;font:15px/1 Arial;padding:16px 26px;border-radius:99px">See who’s coming</a></p>' : '') +
    (m.dash && o.sheet ? cap('YOUR GOOGLE SHEET') + sheetNote.map(p).join('') + '<p style="margin:0 0 24px"><a href="' + esc(o.sheet) + '" style="display:inline-block;border:1px solid #0F0D0C;color:#0F0D0C;text-decoration:none;font:15px/1 Arial;padding:16px 26px;border-radius:99px">Open your Sheet</a></p>' : '') +
    m.after.map(p).join('') +
    '<p style="font:italic 300 18px Georgia;margin:26px 0 28px;color:#0F0D0C">With love,<br>Vowerie</p>' +
    '<p style="font:12px/1.6 Arial;color:#6F6761;margin:0;border-top:1px solid #D6D1CA;padding-top:14px">Questions? Just reply to this email. · <a style="color:#6F6761" href="https://vowerie.com/terms/">Terms</a> · <a style="color:#6F6761" href="https://vowerie.com/privacy/">Privacy</a></p>' +
    '</div></div>'
  const text = [m.title, m.lead].concat(o.couple ? ['Dear ' + o.couple + ','] : [], m.body, m.button ? [m.button[0] + ': ' + m.button[1]] : [],
    m.links && m.links.length ? ['Your guest links:\n' + m.links.map(l => l[0] + ': ' + l[1]).join('\n')] : [],
    m.list ? [m.list.map(x => '- ' + x).join('\n')] : [], m.dash ? ['Your private dashboard: ' + o.dash + '\n' + privateNote] : [], m.dash && o.sheet ? ['Your Google Sheet: ' + o.sheet + '\n' + sheetNote.join('\n')] : [], m.after, ['With love,\nVowerie']).join('\n\n')
  return { subject: m.subject + (o.key === 'notice' || !o.couple ? '' : ' · ' + o.couple), html: html, text: text }
}

// ---------- Stats tab: sales by plan, scene, month, country, add-ons and planner ----------
// Rebuilt after every order, and when you change a Status (e.g. Refunded).
// No custom menu here: it needs an extra Google permission, and the live script would stop until it was allowed.
function onEdit(e) { try { if (e && e.range.getSheet().getName() === 'Orders' && e.range.getRow() > 1) buildStats() } catch (err) {} }

function buildStats() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Orders')
  if (!sh || sh.getLastRow() < 2) return
  const data = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues(), head = data[0]
  const col = k => head.indexOf(label(k)), get = (r, k) => col(k) < 0 ? '' : r[col(k)]
  const rows = data.slice(1).filter(r => String(get(r, 'payCheck')).indexOf('PREVIEW') !== 0 && String(get(r, 'payCheck')).indexOf('✓ Paid') === 0)
  const live = rows.filter(r => get(r, 'status') !== 'Refunded')
  const tally = (list, f) => { const m = {}; list.forEach(r => { const k = f(r) || '(not known)'; m[k] = m[k] || [0, 0]; m[k][0]++; m[k][1] += +get(r, 'paidUSD') || 0 }); return Object.keys(m).sort((a, b) => m[b][1] - m[a][1] || m[b][0] - m[a][0]).map(k => [k, m[k][0], m[k][1]]) }
  const month = r => { const d = get(r, 'received'); return d instanceof Date ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM') : '' }
  const plan = r => String(get(r, 'planName')).split(' ')[0]
  const total = live.reduce((a, r) => a + (+get(r, 'paidUSD') || 0), 0)
  const out = [['Vowerie · sales stats', '', ''], ['Updated ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'd MMM yyyy, h:mm a') + ' · paid orders only, refunds left out, previews left out', '', ''], ['', '', ''],
    ['Couples', live.length, ''], ['Sales (US$, before Stripe fees)', total, ''], ['Average order (US$)', live.length ? total / live.length : 0, ''], ['Refunded', rows.length - live.length, ''], ['', '', '']]
  const block = (title, list) => { out.push([title, 'Couples', 'Sales (US$)']); list.forEach(x => out.push(x)); out.push(['', '', '']) }
  block('By month', tally(live, month).sort((a, b) => String(b[0]).localeCompare(String(a[0]))))
  block('By plan', tally(live, plan))
  block('By scene', tally(live, r => get(r, 'scene')))
  block('By country', tally(live, r => get(r, 'country')))
  block('Paid in currency', tally(live, r => get(r, 'currency')))
  block('Seating add-on', tally(live, r => String(get(r, 'planName')).indexOf('seating chart') >= 0 ? 'With seating chart' : 'Without'))
  block('Planner referrals', tally(live, r => get(r, 'partner') ? String(get(r, 'partner')) : 'No planner'))
  const st = ss.getSheetByName('Stats') || ss.insertSheet('Stats')
  st.clear(); st.getRange(1, 1, out.length, 3).setValues(out)
  st.getRange(1, 1).setFontSize(16).setFontWeight('bold'); st.getRange(2, 1).setFontColor('#777')
  out.forEach((r, i) => { if (r[1] === 'Couples' && r[2] === 'Sales (US$)') st.getRange(i + 1, 1, 1, 3).setFontWeight('bold').setBackground('#EFEDE9') })
  st.getRange(1, 3, out.length, 1).setNumberFormat('$#,##0'); st.getRange(5, 2, 2, 1).setNumberFormat('$#,##0')
  st.setColumnWidth(1, 260); st.setColumnWidths(2, 2, 120); st.setFrozenRows(2)
}

// ---------- The owner's private orders page: vowerie.com/studio/#<code> ----------
// The code is made here once and shown only in the "My dashboard" tab. To change the lock, delete the BOARD_CODE script property.
const BOARD_TAB = 'My dashboard'
function boardLink() {
  const props = PropertiesService.getScriptProperties()
  if (props.getProperty('BOARD_CODE')) return
  const code = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40)
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(BOARD_TAB) || ss.insertSheet(BOARD_TAB)
  sh.clear()
  sh.getRange(1, 1, 3, 1).setValues([['Your private orders dashboard'], [STORE + '/studio/#' + code], ['Keep this link to yourself: anyone who has it can see your orders.']])
  sh.getRange(1, 1).setFontWeight('bold').setFontSize(14)
  sh.setColumnWidth(1, 620)
  props.setProperty('BOARD_CODE', code) // last, so a failed run simply tries again
}
// Only what the page shows: no phone numbers, addresses or guest details.
function board(code) {
  const real = PropertiesService.getScriptProperties().getProperty('BOARD_CODE')
  if (!real || String(code || '') !== real) return { ok: false, why: 'code' }
  const tz = Session.getScriptTimeZone(), iso = d => d ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : ''
  const ss = SpreadsheetApp.getActiveSpreadsheet(), text = v => String(v == null ? '' : v).replace(/^'/, ''), jobs = []
  const sh = ss.getSheetByName('Orders')
  if (sh && sh.getLastRow() > 1) {
    const data = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues(), head = data[0]
    data.slice(1).forEach(r => {
      const get = k => { const c = head.indexOf(label(k)); return c < 0 ? '' : r[c] }
      const status = text(get('status')) || 'New', pay = text(get('payCheck'))
      if (!text(get('couple')) || pay.indexOf('PREVIEW') === 0 || status === 'Refunded') return
      const plan = text(get('planName')), custom = plan.indexOf('Custom') === 0, got = asDate(get('received')), live = asDate(get('liveSince'))
      let due = '', dueFor = ''
      if (got && custom && status === 'New') { due = iso(workingDaysFrom(got, 2)); dueFor = 'Scene plan' }
      else if (got && custom && status === 'Making it') { const d = new Date(got); d.setDate(d.getDate() + 42); due = iso(d); dueFor = 'Preview' }
      else if (got && (status === 'New' || status === 'Making it')) { due = iso(workingDaysFrom(got, /rush/i.test(plan) ? RUSH_DAYS : PLAN_INFO.dfy.days)); dueFor = 'Preview' }
      let ends = ''
      if (live) { const d = new Date(live); d.setFullYear(d.getFullYear() + 1); ends = iso(d) }
      const link = text(get('siteLink')) || text(get('previewLink'))
      jobs.push({ stage: status, couple: text(get('couple')), plan: plan, scene: text(get('scene')), received: iso(got), due: due, dueFor: dueFor,
        wedding: iso(asDate(get('date'))) || text(get('date')), ends: ends, id: text(get('orderId')), paid: pay, link: /^https:\/\//.test(link) ? link : '' })
    })
  }
  const w = ss.getSheetByName(WAIT_TAB)
  if (w && w.getLastRow() > 1) w.getRange(2, 1, w.getLastRow() - 1, WAIT_HEAD.length).getValues().forEach(r => {
    if (!r[1] || r[7] || text(r[8]).trim()) return
    jobs.push({ stage: 'Waiting for form', couple: text(r[1]), plan: PLAN_LABEL[r[2]] || text(r[2]), received: iso(asDate(r[0])), paid: text(r[3]), emails: r[6] ? 3 : r[5] ? 2 : r[4] ? 1 : 0 })
  })
  return { ok: true, today: iso(new Date()), sheet: ss.getUrl(), jobs: jobs }
}

// ---------- Emails and journey map for the owner's page ----------
// Every email is made here by the same code that sends it, so the page always shows today's wording.
// The map itself lives in a second script file, Journey.gs, which is not in this repository.
function guide(code) {
  const real = PropertiesService.getScriptProperties().getProperty('BOARD_CODE')
  if (!real || String(code || '') !== real) return { ok: false, why: 'code' }
  return { ok: true, emails: sampleEmails(), map: typeof JOURNEY === 'undefined' ? null : JOURNEY }
}
function sampleEmails() {
  const all = ['dfy', 'sig', 'cus'], v = (name, m) => ({ v: name, subject: m.subject, html: m.html || m.htmlBody })
  const plans = f => all.map(p => v(PLAN_LABEL[p], f(p)))
  const order = (plan, extras) => orderMail({ plan: plan, planName: PLAN_LABEL[plan], extras: extras || '', orderId: 'EXAMPLE', name1: 'Clara', name2: 'Theo', email: 'clara@example.com',
    scene: plan === 'cus' ? '' : 'villa', date: '2027-07-24', venue: plan === 'cus' ? 'Your venue, Italy' : 'Villa example, Tuscany', payCheck: '✓ Paid', paidAmount: 'USD ' + (PRICE[plan][1] + (extras ? EXTRA.rush.price : 0)) + '.00' })
  const later = (key, plan, o) => laterEmail(Object.assign({ key: key, plan: plan, couple: 'Clara & Theo', preview: 'https://preview.example/', site: 'https://clara-and-theo.example/', dash: 'https://clara-and-theo.example/couple/', guests: '', left: 1, end: '14 January 2028' }, o))
  const NEW_LIVE = { sheet: 'https://docs.google.com/', email: 'clara@example.com' }
  return {
    quiz: Object.keys(MATCH_SCENES).map(s => v(s === 'atelier' ? 'Custom' : MATCH_SCENES[s].name, matchEmail(s, s === 'atelier' ? 'cus' : 'dfy'))),
    paid: plans(p => waitEmail(0, p, 'example')),
    day2: plans(p => waitEmail(1, p, 'example')),
    day5: [v('Every plan', waitEmail(2, 'dfy', 'example'))],
    order: [v('Essential', order('dfy')), v('Essential with rush', order('dfy', 'rush:1')), v('Premium', order('sig')), v('Premium with rush', order('sig', 'rush:1')), v('Custom', order('cus'))],
    preview: plans(p => later('preview', p)),
    changes: [v('One round left', later('changes', 'dfy')), v('No rounds left', later('changes', 'dfy', { left: 0 }))],
    nudge1: [v('Every plan', later('nudge1', 'dfy'))],
    nudge2: [v('Every plan', later('nudge2', 'dfy'))],
    refund: [v('Before their form', later('refund', 'dfy', { couple: '' })), v('After their form', later('refund', 'dfy'))],
    liveNew: [v('Without seating', later('live', 'dfy', NEW_LIVE)), v('With seating', later('live', 'sig', Object.assign({ seats: true, guests: 'Family: https://clara-and-theo.example/?g=family\nFriends: https://clara-and-theo.example/?g=friends' }, NEW_LIVE)))],
    live: [v('One link for everyone', later('live', 'dfy')), v('A link for each group', later('live', 'sig', { guests: 'Family: https://clara-and-theo.example/?g=family\nFriends: https://clara-and-theo.example/?g=friends' }))],
    thanks: [v('Every plan', later('thanks', 'dfy'))],
    notice: [v('Every plan', later('notice', 'dfy'))]
  }
}
