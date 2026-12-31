// Shared by every store page: one place for the name, links and settings,
// plus the header, footer and small helpers.
const CONFIG = {
  test: false,
  payTest: false,                          // true while the Stripe links below are sandbox (test card only). Set false once the live links are in.
  quiz: false,                            // false = the scene quiz is switched off everywhere (no nav link, no home-page pop-up). Set true to bring it back.
  mustiqueLive: true,                     // The Pearl Beach (code name "mustique"): false = waitlist on its page, true = Book buttons                              // TEST MODE: everything is $0 and Book skips payment, straight to the order form. Set to false before launch.
  brand: 'Vowerie',
  url: 'https://vowerie.com',   // the store's web address; change it when you move to your own domain, then run tools/seo.py
  demo: 'https://vowerie-villa.pages.dev',
  cathedralLive: true,                    // The Cathedral: false = waitlist on its page, true = Book buttons
  amalfiLive: true,                       // The Amalfi: false = waitlist on its page, true = Book buttons
  demos: { villa: 'https://vowerie-villa.pages.dev', pearl: 'https://vowerie-pearl-beach.pages.dev', amalfi: 'https://vowerie-amalfi.pages.dev', cathedral: 'https://vowerie-cathedral.pages.dev' },
  email: 'hello@vowerie.com',                               // business email, e.g. hello@yourbrand.com
  studio: 'https://script.google.com/macros/s/AKfycbzNAjtqzyAX4IY2NwryMaeszl3fBIr6C8pTObjgMwXFF_keZHj01OUPVtu8XO1Gy-sz-w/exec',                              // the studio Apps Script web app address (orders, quiz, enquiries)
  buy: { dfy: 'https://buy.stripe.com/3cI5kC5gU6St1tM2017wA02', dfySeat: 'https://buy.stripe.com/7sY00idNqfoZfkC4897wA01', sig: 'https://buy.stripe.com/28E7sKaBe5Opb4m4897wA00', cus: 'https://buy.stripe.com/14AeVc9xafoZfkCfQR7wA03' },      // Stripe payment links, one per plan
  // Paid extras, ticked beside the plan so everything is one payment. Prices are also in backend/Code.gs (EXTRA): change both.
  extras: {
    seat: { name: 'Seating chart', price: 49, plans: ['dfy'], note: 'Guests type their name and see their table.' },
    std: { name: 'Save-the-date', price: 39, plans: ['dfy', 'sig', 'cus'], note: 'A matching one-scene page to send ahead of the invitation.' },
    domain: { name: 'Your own web address', price: 49, plans: ['dfy'], note: 'Like emmaandjames.com. We set it up; the name itself is usually $10–11 a year.' },
    rush: { name: 'Rush delivery', price: 59, plans: ['dfy', 'sig'], note: 'Your preview in 3 working days instead of 5–7, counted from when you send your details.' },
    lang: { name: 'Extra language', price: 39, plans: ['dfy', 'sig', 'cus'], max: 3, note: '' }
  },
  plans: {
    dfy: { name: 'Essential', price: 199, was: 249, photos: 6, languages: 2 },
    sig: { name: 'Premium', price: 349, was: 449, photos: 12, languages: 3 },
    cus: { name: 'Custom', price: 799, was: 990, photos: 12, languages: 3 }
  }
}

if (CONFIG.test) Object.values(CONFIG.plans).forEach(p => { p.price = 0 })

const NAV = [['/shop/', 'Shop'], ...(CONFIG.quiz ? [['/quiz/', 'Find your scene']] : []), ['/#pricing', 'Pricing'], ['/#how', 'How it works'], ['/#faq', 'FAQ']]

function siteChrome() {
  const here = location.pathname.replace(/index\.html$/, '')
  const head = document.getElementById('site-header')
  if (head) {
    head.outerHTML = `<div class="bar">${CONFIG.test ? '<b>Test mode:</b> prices are $0 and no payment is taken.' : CONFIG.payTest ? '<b>Preview:</b> checkout is in test mode, so no real payment can be taken yet.' : `Founding couples: launch prices for our first 10 weddings. <b>From $${CONFIG.plans.dfy.price}.</b>`}</div>
<header id="top"><div class="wrap hd">
  <a class="brand" href="/" data-brand></a>
  <nav aria-label="Main" id="mainnav"><ul>${NAV.map(([h, t]) => `<li><a href="${h}"${here === h ? ' aria-current="page"' : ''}>${t}</a></li>`).join('')}</ul></nav>
  <a class="btn" href="/shop/">Get started</a>
  <button class="menu" type="button" aria-expanded="false" aria-controls="mainnav" aria-label="Menu"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 8h16M4 16h16"/></svg></button>
</div></header>`
    const hd = document.querySelector('header'), mb = hd.querySelector('.menu')
    mb.addEventListener('click', () => { const o = hd.classList.toggle('open'); mb.setAttribute('aria-expanded', o) })
    hd.querySelectorAll('nav a').forEach(a => a.addEventListener('click', () => { hd.classList.remove('open'); mb.setAttribute('aria-expanded', 'false') }))
    addEventListener('scroll', () => hd.classList.toggle('scrolled', scrollY > 8), { passive: true })
  }
  const foot = document.getElementById('site-footer')
  if (foot) {
    foot.outerHTML = `<footer><div class="wrap">
  <div class="ft">
    <div><a class="brand" href="/" data-brand></a><p>Painted wedding invitation websites. Painted scenes your guests scroll through, sent with one link, opened like an heirloom.</p></div>
    <ul><li><a href="/shop/">Shop</a></li>${CONFIG.quiz ? '<li><a href="/quiz/">Find your scene</a></li>' : ''}<li><a href="/#pricing">Pricing</a></li><li><a href="/#faq">FAQ</a></li><li><a href="/partners/">For planners</a></li><li><a data-demo href="${CONFIG.demo}" target="_blank" rel="noopener">Live demo</a></li>${CONFIG.email ? `<li><a href="mailto:${CONFIG.email}">Contact</a></li>` : ''}</ul>
  </div>
  <div class="legal"><span>© ${new Date().getFullYear()} <span data-brand></span></span><span class="legal-links"><a href="/terms/">Terms</a><a href="/privacy/">Privacy</a><a href="/refunds/">Refunds</a></span><span>Made with care for couples everywhere.</span></div>
</div></footer>`
  }
  document.querySelectorAll('[data-brand]').forEach(n => { n.textContent = CONFIG.brand })
  document.title = document.title.replace(/^[^·|]*/, CONFIG.brand + ' ')
  document.querySelectorAll('[data-demo]').forEach(a => { a.href = CONFIG.demo })
  document.querySelectorAll('[data-price]').forEach(n => { const p = CONFIG.plans[n.dataset.price]; if (p) n.textContent = '$' + p.price })
  document.querySelectorAll('[data-was]').forEach(n => { const p = CONFIG.plans[n.dataset.was]; if (p) n.textContent = '$' + p.was })
}

// Ask the studio something and get its answer.
function jsonp(url, wait = 10000) {
  return new Promise((ok, no) => {
    const cb = 'vw' + Date.now(), s = document.createElement('script')
    const end = () => { clearTimeout(t); delete window[cb]; s.remove() }
    const t = setTimeout(() => { end(); no(new Error('timeout')) }, wait)
    window[cb] = d => { end(); ok(d) }
    s.onerror = () => { end(); no(new Error('network')) }
    s.src = url + (url.includes('?') ? '&' : '?') + 'callback=' + cb; document.head.appendChild(s)
  })
}

// Paid extras beside the plan. draw(plan) shows the ones that plan can add; total() is their price; picked() is what the couple chose.
function extrasBox(el, onChange) {
  const got = {}
  let plan = ''
  const list = () => Object.entries(CONFIG.extras).filter(([, x]) => x.plans.includes(plan))
  const api = {
    draw(k) {
      if (k === plan) return
      plan = k
      el.innerHTML = '<legend>Add anything extra?</legend>' + list().map(([id, x]) => x.max
        ? `<label class="check extra"><select name="x-${id}" aria-label="${x.name}s">${Array.from({ length: x.max + 1 }, (_, n) => `<option value="${n}"${(got[id] || 0) === n ? ' selected' : ''}>${n}</option>`).join('')}</select><span>${x.name}s · $${x.price} each<br><small>${CONFIG.plans[k].languages} are already included.</small></span></label>`
        : `<label class="check extra"><input type="checkbox" name="x-${id}" value="1"${got[id] ? ' checked' : ''}><span>${x.name} · $${x.price}<br><small>${x.note}</small></span></label>`).join('')
    },
    // a browser that reloads the page (e.g. Back from Stripe) puts the ticks back by itself: read them again
    sync() { el.querySelectorAll('[name^=x-]').forEach(i => { got[i.name.slice(2)] = i.type === 'checkbox' ? +i.checked : +i.value }) },
    picked: () => Object.fromEntries(list().filter(([id]) => got[id]).map(([id]) => [id, got[id]])),
    total: () => list().reduce((n, [id, x]) => n + (got[id] || 0) * x.price, 0)
  }
  el.addEventListener('change', e => { got[e.target.name.slice(2)] = e.target.type === 'checkbox' ? +e.target.checked : +e.target.value; onChange() })
  return api
}
// One payment for the plan and its extras. Plain plans (and Essential with seating) use their fixed Stripe link; any other mix gets its own checkout.
function wireBook(a, plan, extras) {
  const ids = Object.keys(extras)
  a.dataset.buy = plan === 'dfy' && ids.length === 1 && extras.seat ? 'dfySeat' : plan
  const mixed = ids.length > 0 && a.dataset.buy === plan
  a.onclick = !mixed ? null : async e => {
    e.preventDefault()
    if (a.getAttribute('aria-busy')) return
    const text = a.textContent, note = a.parentElement.nextElementSibling && a.parentElement.nextElementSibling.matches('.booknote') ? a.parentElement.nextElementSibling : null
    a.setAttribute('aria-busy', 'true'); a.textContent = 'Opening checkout…'; if (note) note.hidden = true
    try { localStorage.setItem('vw-scene', JSON.stringify({ scene: a.dataset.scene || '', at: Date.now() })) } catch (x) {}
    let r = null
    try { r = await jsonp(CONFIG.studio + '?action=checkout&plan=' + plan + '&scene=' + (a.dataset.scene || '') + '&extras=' + ids.map(i => i + ':' + extras[i]).join(',') + (CONFIG.ref ? '&ref=' + encodeURIComponent(CONFIG.ref) : ''), 20000) } catch (x) {}
    a.removeAttribute('aria-busy'); a.textContent = text
    if (r && /^https:\/\/(checkout|buy)\.stripe\.com\//.test(r.url || '')) { location.href = r.url; return }
    if (note) { note.hidden = false; note.textContent = 'The checkout didn’t open. Please press Book again, or email ' + CONFIG.email + '.' }
  }
}
// coming back with the browser's Back button: the button must not be stuck on "Opening checkout…"
addEventListener('pageshow', () => document.querySelectorAll('[aria-busy]').forEach(a => a.removeAttribute('aria-busy')))

// Booking buttons: Stripe link when it exists, email when it doesn't, otherwise "opening soon".
function wireBuy(root = document) {
  root.querySelectorAll('[data-buy]').forEach(a => {
    const k = a.dataset.buy, u = CONFIG.buy[k]
    const plan = k === 'dfySeat' ? 'dfy' : k
    a.removeAttribute('aria-disabled')
    if (CONFIG.test) { a.href = '/order/?plan=' + plan + (k === 'dfySeat' ? '&seat=1' : '') + (a.dataset.scene ? '&scene=' + a.dataset.scene : ''); a.textContent = a.dataset.label || a.textContent; return }
    // the scene and planner's code travel with the payment, so the order form knows them on any device
    if (u) { a.href = u + '?client_reference_id=' + (plan === 'cus' ? 'custom' : a.dataset.scene || 'custom') + (CONFIG.ref ? '_' + CONFIG.ref : ''); a.target = '_self'
      if (a.onclick) a.href = location.pathname + '?plan=' + plan // with extras, only a real press opens the right checkout: "open in new tab" must not lead to a payment without them
      a.textContent = a.dataset.label || a.textContent
      a.addEventListener('click', () => { try { localStorage.setItem('vw-scene', JSON.stringify({ scene: a.dataset.scene || '', at: Date.now() })) } catch (e) {} }) }
    else if (CONFIG.email) a.href = 'mailto:' + CONFIG.email + '?subject=' + encodeURIComponent('Booking: ' + (CONFIG.plans[plan] || {}).name)
    else { a.textContent = 'Bookings open soon'; a.setAttribute('aria-disabled', 'true'); a.removeAttribute('href') }
  })
}

// Send a small form to the studio script. Fire-and-forget: Google doesn't let pages read its reply.
async function sendStudio(fields) {
  if (!CONFIG.studio) return false
  const body = new URLSearchParams(fields)
  await fetch(CONFIG.studio, { method: 'POST', mode: 'no-cors', body })
  return true
}

// Email capture blocks: <form class="capture" data-capture="tag">
function wireCapture(root = document) {
  root.querySelectorAll('form[data-capture]').forEach(f => {
    const msg = document.createElement('p'); msg.className = 'capture-msg'; msg.setAttribute('aria-live', 'polite'); f.after(msg)
    f.addEventListener('submit', async e => {
      e.preventDefault()
      const email = (new FormData(f).get('email') || '').trim()
      if (!email) return
      const btn = f.querySelector('button'); btn.disabled = true
      try {
        const sent = await sendStudio({ type: 'lead', tag: f.dataset.capture, email, page: location.pathname })
        msg.className = 'capture-msg ok'
        msg.textContent = sent ? (/^quiz:/.test(f.dataset.capture) ? 'Thank you, it’s on its way to your inbox.' : 'Thank you, you’re on the list.') : 'Thank you! (Preview only: sign-ups switch on once the studio email is connected.)'
        f.reset()
      } catch (err) { msg.className = 'capture-msg err'; msg.textContent = 'That didn’t send. Please check your connection and try again.'; btn.disabled = false }
    })
  })
}

function reveal() {
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target) } }), { rootMargin: '0px 0px -8% 0px' }) : null
  document.querySelectorAll('.rv').forEach(el => io ? io.observe(el) : el.classList.add('in'))
}

// Home page phone: plays the live demo inside it, and a QR code to open it on a phone (desktop only).
function heroPhone() {
  const phone = document.getElementById('phone')
  if (!phone) return
  const go = () => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || (navigator.connection && navigator.connection.saveData)) return
    const f = document.createElement('iframe')
    f.src = CONFIG.demo + '/?tour=1'; f.title = 'The Villa demo, playing'; f.tabIndex = -1; f.setAttribute('aria-hidden', 'true')
    f.onload = () => setTimeout(() => phone.classList.add('live'), 600)
    phone.querySelector('.screen').appendChild(f)
  }
  if (document.readyState === 'complete') setTimeout(go, 800); else addEventListener('load', () => setTimeout(go, 800))
  const qr = document.getElementById('qr')
  if (!qr || !matchMedia('(min-width: 861px)').matches) return
  const s = document.createElement('script')
  s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js'
  s.onload = () => { const q = qrcode(0, 'M'); q.addData(CONFIG.demo); q.make(); document.getElementById('qrCode').innerHTML = q.createSvgTag({ cellSize: 3, margin: 0, scalable: true }); qr.hidden = false }
  document.head.appendChild(s)
}

// Planner Partner links: ?ref=CODE is remembered for 90 days and sent with the order.
function partnerRef() {
  try {
    const r = new URLSearchParams(location.search).get('ref')
    if (r && /^[\w-]{2,30}$/.test(r)) localStorage.setItem('ss_ref', JSON.stringify({ code: r.toUpperCase(), at: Date.now() }))
    const v = JSON.parse(localStorage.getItem('ss_ref') || 'null')
    return v && Date.now() - v.at < 90 * 864e5 ? v.code : ''
  } catch (e) { return '' }
}
CONFIG.ref = partnerRef()

// Template pages: a phone that plays the demo when tapped, then glides down by itself.
// Guests can touch and scroll inside it at any time; that stops the glide.
function playPhones() {
  document.querySelectorAll('.phone[data-play]').forEach(phone => {
    const url = CONFIG.demos[phone.dataset.play]
    const btn = phone.querySelector('.playbtn')
    phone.parentElement.querySelectorAll('[data-demo-link]').forEach(a => { a.href = url })
    btn.addEventListener('click', () => {
      if (phone.classList.contains('playing')) return
      phone.classList.add('playing'); btn.textContent = 'Opening…'
      const f = document.createElement('iframe')
      f.src = url + '/?tour=1'; f.title = phone.dataset.title || 'Template demo'; f.allow = 'autoplay'
      f.onload = () => setTimeout(() => { phone.classList.add('live'); btn.hidden = true }, 500)
      phone.querySelector('.screen').appendChild(f)
    })
  })
}
// Home page: the scene quiz opens as a pop-up once the visitor scrolls past the hero. "No thanks" is remembered
// for 30 days in this browser. Inside the pop-up the quiz page runs with ?embed=1.
function quizPopup() {
  if (!CONFIG.quiz) return
  if (location.pathname !== '/' || /[?&]noquiz/.test(location.search)) return
  try { if (Date.now() < +localStorage.getItem('vw-quiz-off')) return } catch (e) {}
  const d = document.createElement('div')
  d.className = 'qpop'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-label', 'Find your scene')
  d.innerHTML = `<div class="qpop-box"><div class="qpop-top"><p class="kick">Find your scene · 5 quick questions</p>
    <button type="button" class="qpop-x" aria-label="Close">×</button></div>
    <iframe src="/quiz/?embed=1" title="Find your scene quiz"></iframe>
    <button type="button" class="qpop-no">No thanks, I’ll look around</button></div>`
  const close = () => { d.classList.remove('on'); document.documentElement.classList.remove('qpop-open'); setTimeout(() => d.remove(), 300) }
  const optOut = () => { try { localStorage.setItem('vw-quiz-off', Date.now() + 30 * 864e5) } catch (e) {} close() }
  d.querySelector('.qpop-x').onclick = optOut; d.querySelector('.qpop-no').onclick = optOut
  d.addEventListener('click', e => { if (e.target === d) optOut() })
  addEventListener('keydown', e => { if (e.key === 'Escape' && d.isConnected) optOut() })
  document.body.appendChild(d)
  requestAnimationFrame(() => { d.classList.add('on'); document.documentElement.classList.add('qpop-open') })
}
// Quiz inside the pop-up: no header or footer, and links open in the main window.
if (/[?&]embed=1/.test(location.search)) {
  document.documentElement.classList.add('embed')
  const b = document.createElement('base'); b.target = '_top'; document.head.appendChild(b)
}
siteChrome(); wireBuy(); wireCapture(); reveal(); heroPhone(); playPhones()
// The quiz waits until the visitor has scrolled past the hero (and seen the painted phone), or 40 seconds
let quizShown = false
const quizOnce = () => { if (quizShown) return; quizShown = true; removeEventListener('scroll', quizScroll); quizPopup() }
const quizScroll = () => { if (scrollY > innerHeight * 0.9) quizOnce() }
if (CONFIG.quiz) { addEventListener('scroll', quizScroll, { passive: true }); setTimeout(quizOnce, 40000) }
