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

function doPost(e) {
  const p = (e && e.parameter) || {}
  const lock = LockService.getScriptLock()
  lock.waitLock(20000)
  try {
    if (p.type === 'photo') return json(savePhoto(p))
    if (p.type === 'lead') { append('Leads', clean(p, ['data'])); return json({ ok: true }) }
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
      const folder = orderFolder(p.orderId)
      folder.setName(p.orderId + ' · ' + [p.name1, p.name2].filter(String).join(' & '))
      const row = clean(p); row.photos = folder.getUrl()
      const v = isPreview(p.sessionId) ? null : p.sessionId ? verify(p.sessionId) : null
      if (isPreview(p.sessionId)) row.payCheck = 'PREVIEW · owner test, not a real order'
      else if (v && v.configured) {
        row.payCheck = v.paid ? '✓ Paid ' + v.amount + (v.plan && v.plan !== p.plan ? ' · ⚠ paid for ' + v.items : '') : '⚠ NO PAYMENT FOUND'
        if (v.seat) row.seatingPaid = 'yes'
      }
      addOrder(row)
      notifyOrder(row)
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
  let out = { ok: true, service: 'studio' }
  if (p.action === 'verify') {
    const v = isPreview(p.session) ? { configured: true, paid: true, plan: p.plan || 'dfy', seat: p.seat === '1', amount: 'preview', preview: true } : verify(p.session)
    out = { preview: !!v.preview, configured: v.configured, paid: !!v.paid, plan: v.plan || '', seat: !!v.seat, email: v.email || '', amount: v.amount || '', used: v.paid && !v.preview ? sessionUsed(p.session) : false }
  }
  if (p.callback && /^[\w.]{1,40}$/.test(p.callback))
    return ContentService.createTextOutput(p.callback + '(' + JSON.stringify(out) + ')').setMimeType(ContentService.MimeType.JAVASCRIPT)
  return json(out)
}

// Asks Stripe whether this checkout was paid, and what for. Needs the STRIPE_KEY script property.
function verify(sid) {
  const key = PropertiesService.getScriptProperties().getProperty('STRIPE_KEY')
  if (!key) return { configured: false }
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(String(sid || ''))) return { configured: true, paid: false }
  const r = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions/' + sid + '?expand[]=line_items',
    { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true })
  if (r.getResponseCode() !== 200) return { configured: true, paid: false }
  const s = JSON.parse(r.getContentText())
  const names = ((s.line_items && s.line_items.data) || []).map(i => i.description || '')
  const has = w => names.some(n => n.indexOf(w) >= 0)
  const plan = (has('Custom') || has('Atelier')) ? 'cus' : (has('Premium') || has('Signature')) ? 'sig' : (has('Essential') || has('Done For You')) ? 'dfy' : ''
  return { configured: true, paid: s.payment_status === 'paid', plan: plan, seat: has('Seating'), items: names.join(' + '),
    email: (s.customer_details && s.customer_details.email) || '',
    amount: String(s.currency || '').toUpperCase() + ' ' + ((s.amount_total || 0) / 100).toFixed(2) }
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
  if (!p.orderId || !p.data) return { ok: false }
  const bytes = Utilities.base64Decode(p.data)
  if (bytes.length > 8 * 1024 * 1024) return { ok: false, error: 'too large' }
  const name = (p.slot || 'photo') + '.jpg'
  orderFolder(p.orderId).createFile(Utilities.newBlob(bytes, 'image/jpeg', name))
  return { ok: true }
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
  Object.keys(obj).forEach(k => { if (headers.indexOf(k) < 0) headers.push(k) })
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold')
  sh.setFrozenRows(1)
  sh.appendRow(headers.map(h => obj[h] === undefined ? '' : obj[h]))
}

// Drops internal keys and stops anything typed from being read as a formula.
function clean(p, drop) {
  const out = {}
  Object.keys(p).forEach(k => {
    if (k === 'type' || (drop || []).indexOf(k) >= 0) return
    let v = String(p[k]).slice(0, 5000)
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v
    out[k] = v
  })
  return out
}

// ---------- Orders tab: readable columns, newest first, status dropdown ----------
const ORDER_COLS = [
  ['status', 'Status', 120], ['received', 'Received', 120], ['couple', 'Couple', 170], ['planName', 'Plan', 140],
  ['payCheck', 'Payment', 170], ['scene', 'Scene', 110], ['date', 'Wedding date', 110], ['venue', 'Venue', 160],
  ['email', 'Email', 200], ['phone', 'Phone', 130], ['languages', 'Languages', 150], ['photos', 'Photos', 100],
  ['designRequests', 'Design requests', 260], ['colours', 'Colours', 150], ['story', 'Story', 300],
  ['schedule', 'Schedule', 240], ['events', 'Events', 240], ['groups', 'Guest groups', 220], ['hotels', 'Hotels', 240],
  ['transport', 'Getting there', 220], ['gifts', 'Gifts note', 220], ['dress', 'Dress code', 150], ['rsvpBy', 'RSVP by', 100],
  ['hosts', 'Hosts line', 170], ['song', 'Song', 150], ['venueAddress', 'Venue address', 180],
  ['moodLink', 'Moodboard', 180], ['feel', 'Feel', 150], ['details', 'Details', 220], ['venueLinks', 'Venue links', 180],
  ['scenes', 'Spots to paint', 220], ['light', 'Light', 110], ['notes', 'Notes', 240], ['partner', 'Partner', 110],
  ['orderId', 'Order ID', 130], ['sessionId', 'Stripe checkout', 160]]
const STATUSES = ['New', 'Making it', 'Preview sent', 'Changes', 'Live', 'Refunded']
const SKIP = ['plan', 'name1', 'name2', 'seatingPaid', 'addonSeating', 'langOther', 'photoRights', 'photoCount', 'paidVia']
function label(k) { const c = ORDER_COLS.filter(c => c[0] === k)[0]; return c ? c[1] : k }

// Turns the raw form fields into the readable row.
function shapeOrder(o) {
  const r = Object.assign({}, o)
  r.status = r.status || 'New'
  r.couple = r.couple || [o.name1, o.name2].filter(String).join(' & ')
  if (o.seatingPaid === 'yes') r.planName = (r.planName || '') + ' + seating chart'
  else if (o.addonSeating === 'yes') r.planName = (r.planName || '') + ' · wants seating ($49 link)'
  if (o.langOther) r.languages = [o.languages, 'also: ' + o.langOther + ' (send $39 link)'].filter(String).join(' · ')
  r.scene = { villa: 'The Villa', mustique: 'The Pearl Beach', amalfi: 'The Amalfi' }[o.scene] || o.scene || ''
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
  if (k === 'photos' && /^https:/.test(v)) return '=HYPERLINK("' + v + '","Open photos")'
  return v
}
function styleRow(sh, row, head) {
  sh.getRange(row, 1, 1, head.length).setFontWeight('normal').setFontColor('#1a1a1a').setBackground(null)
    .setWrap(true).setVerticalAlignment('top').setFontSize(10)
  sh.getRange(row, 2).setNumberFormat('d mmm yyyy, h:mm am/pm')
  sh.getRange(row, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).build()).setFontWeight('bold')
  sh.getRange(row, 3).setFontWeight('bold')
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
  MailApp.sendEmail({ to: OWNER_EMAIL, subject: 'New order: ' + r.couple + ' · ' + (r.planName || ''), htmlBody: html, body: keys.map(k => label(k) + ': ' + r[k]).join('\n'), replyTo: row.email || OWNER_EMAIL })
}

function notify(subject, obj) {
  if (!OWNER_EMAIL) return
  const body = Object.keys(obj).map(k => k + ': ' + obj[k]).join('\n')
  MailApp.sendEmail({ to: OWNER_EMAIL, subject: subject, body: body, replyTo: obj.email || OWNER_EMAIL })
}

function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON) }
