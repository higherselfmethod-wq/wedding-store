/**
 * Studio inbox for the store: quiz sign-ups, waitlists, Atelier enquiries, planner partner applications and orders.
 *
 * Install (in the business Google account):
 * 1. Make a new Google Sheet called "Studio". Extensions > Apps Script. Paste this file over Code.gs.
 * 2. Set OWNER_EMAIL below. Save.
 * 3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Deploy and allow access.
 * 4. Copy the web app address into CONFIG.studio in assets/site.js.
 *
 * Tabs "Leads", "Enquiries", "Partners" and "Orders" are created on first use. The Orders tab has a
 * "partner" column: filter it at the start of each month to work out commissions (15% per live site).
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
      notify('New Atelier enquiry: ' + (p.names || ''), p)
      return json({ ok: true })
    }
    if (p.type === 'order') {
      const folder = orderFolder(p.orderId)
      folder.setName(p.orderId + ' · ' + [p.name1, p.name2].filter(String).join(' & '))
      const row = clean(p); row.photos = folder.getUrl()
      append('Orders', row)
      notify('New order: ' + (p.name1 || '') + ' & ' + (p.name2 || '') + ' · ' + (p.planName || ''), row)
      return json({ ok: true })
    }
    return json({ ok: false, error: 'unknown type' })
  } finally {
    lock.releaseLock()
  }
}

function doGet() { return json({ ok: true, service: 'studio' }) }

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

function notify(subject, obj) {
  if (!OWNER_EMAIL) return
  const body = Object.keys(obj).map(k => k + ': ' + obj[k]).join('\n')
  MailApp.sendEmail({ to: OWNER_EMAIL, subject: subject, body: body, replyTo: obj.email || OWNER_EMAIL })
}

function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON) }
