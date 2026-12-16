#!/usr/bin/env python3
"""
Search and AI-readiness for the store, in one place.

Run it after you change a page, the brand name or the web address:
    python3 tools/seo.py          rewrites every page's head tags, header/footer links,
                                  sitemap.xml, robots.txt and llms.txt
    python3 tools/seo.py --check  only checks, and fails if a page breaks a rule

The brand name, web address and prices are read from assets/site.js (CONFIG),
so renaming the business or moving to your own domain is: edit site.js, run this.
"""
import html, json, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS = (ROOT / 'assets/site.js').read_text()

def cfg(key):
    m = re.search(rf"^\s*{key}:\s*'([^']*)'", JS, re.M)
    if not m: sys.exit(f'CONFIG.{key} not found in assets/site.js')
    return m.group(1)

BRAND, URL, DEMO = cfg('brand'), cfg('url').rstrip('/'), cfg('demo')
PRICES = {k: int(v) for k, v in re.findall(r"(dfy|sig|cus): \{ name: '[^']*', price: (\d+)", JS)}
INDEXNOW_KEY = 'f3b9c2e8a4d64a1c9e7b5d2f0a8c6e41'
SUMMARY = (f'{BRAND} makes painted wedding websites that guests walk through: a hand-painted place, '
           'such as a Tuscan villa, that guests scroll through like a short film, ending at their RSVP. '
           'Each site is built for the couple from their details and shared with one link.')

# One entry per page. og: the share image in assets/og/. crumbs: the path shown in breadcrumbs.
PAGES = {
    '/':                  dict(file='index.html', title='Painted wedding invitation websites', og='home', kind='home'),
    '/shop/':             dict(file='shop/index.html', title='Shop the collection', og='shop', crumbs=['Shop']),
    '/shop/the-villa/':   dict(file='shop/the-villa/index.html', title='The Villa', og='villa', crumbs=['Shop', 'The Villa'],
                               product=dict(name='The Villa', plans=['dfy', 'sig', 'cus'])),
    '/shop/the-pearl-beach/':dict(file='shop/the-pearl-beach/index.html', title='The Pearl Beach · Beach wedding website', og='pearl-beach', crumbs=['Shop', 'The Pearl Beach']),
    '/shop/the-amalfi/':dict(file='shop/the-amalfi/index.html', title='The Amalfi · Amalfi Coast wedding website', og='amalfi', crumbs=['Shop', 'The Amalfi']),
    '/shop/custom/': dict(file='shop/custom/index.html', title='Custom · Your venue, painted', og='atelier', crumbs=['Shop', 'Custom'],
                               product=dict(name='Custom wedding website', plans=['cus'])),
    '/quiz/':             dict(file='quiz/index.html', title='Find your scene', og='quiz'),
    '/partners/':         dict(file='partners/index.html', title='Planner Partners', og='partners'),
    '/order/':            dict(file='order/index.html', title='Your wedding details', og='home', noindex=True),
    '/terms/':            dict(file='terms/index.html', title='Terms of service', og='home', crumbs=['Terms']),
    '/privacy/':          dict(file='privacy/index.html', title='Privacy policy', og='home', crumbs=['Privacy']),
    '/refunds/':          dict(file='refunds/index.html', title='Refund policy', og='home', crumbs=['Refunds']),
    '/blog/':             dict(file='blog/index.html', title='Journal', og='home', crumbs=['Journal']),
    '/blog/destination-wedding-invitation-wording/': dict(file='blog/destination-wedding-invitation-wording/index.html',
                               title='Destination wedding invitation wording: 32 examples', og='home', crumbs=['Journal', 'Destination wedding invitation wording'],
                               crumb_root='/blog/', article=dict(published='2026-12-16', image='/assets/s-terrace.webp')),
    '/blog/is-a-digital-wedding-invitation-worth-it/': dict(file='blog/is-a-digital-wedding-invitation-worth-it/index.html',
                               title='Is a digital wedding invitation worth it?', og='home', crumbs=['Journal', 'Is a digital wedding invitation worth it?'],
                               crumb_root='/blog/', article=dict(published='2026-12-16', image='/assets/s-gates.webp')),
    '/404':               dict(file='404.html', title='Page not found', og='home', noindex=True, nolink=True),
}
PLAN_NAMES = {'dfy': 'Essential', 'sig': 'Premium', 'cus': 'Custom'}
NAV = [('/shop/', 'Shop'), ('/quiz/', 'Find your scene'), ('/#pricing', 'Pricing'), ('/#how', 'How it works'), ('/#faq', 'FAQ')]

e = lambda s: html.escape(s, quote=True)
text = lambda s: re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', s))).strip()

def meta_desc(src):
    m = re.search(r'<meta name="description" content="([^"]*)">', src)
    return html.unescape(m.group(1)) if m else ''

def faqs(src):
    return [(text(q), text(a)) for q, a in re.findall(r'<details[^>]*>\s*<summary>((?:(?!</summary>).)*)</summary>\s*<p>(.*?)</p>\s*</details>', src, re.S)]

def lastmod(file):
    out = subprocess.run(['git', 'log', '-1', '--format=%cs', '--', file], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    return out or None

def jsonld(path, p, src):
    url = URL + path
    org = {'@type': 'Organization', '@id': URL + '/#org', 'name': BRAND, 'url': URL + '/',
           'image': f'{URL}/assets/og/home.jpg', 'description': SUMMARY}
    graph = [org, {'@type': 'WebSite', '@id': URL + '/#website', 'name': BRAND, 'url': URL + '/', 'publisher': {'@id': URL + '/#org'}}]
    graph.append({'@type': 'WebPage', '@id': url + '#page', 'url': url, 'name': f'{BRAND} · {p["title"]}',
                  'description': meta_desc(src), 'isPartOf': {'@id': URL + '/#website'},
                  'primaryImageOfPage': f'{URL}/assets/og/{p["og"]}.jpg'})
    if p.get('crumbs'):
        items, trail = [('Home', URL + '/')], ''
        for i, name in enumerate(p['crumbs']):
            last = i == len(p['crumbs']) - 1
            items.append((name, URL + (path if last else p.get('crumb_root', '/shop/'))))
        graph.append({'@type': 'BreadcrumbList', 'itemListElement': [
            {'@type': 'ListItem', 'position': i + 1, 'name': n, 'item': u} for i, (n, u) in enumerate(items)]})
    if p.get('product'):
        pr = p['product']
        graph.append({'@type': 'Product', 'name': pr['name'], 'description': meta_desc(src), 'url': url,
                      'image': f'{URL}/assets/og/{p["og"]}.jpg', 'brand': {'@id': URL + '/#org'},
                      'offers': [{'@type': 'Offer', 'name': PLAN_NAMES[k], 'price': PRICES[k], 'priceCurrency': 'USD',
                                  'availability': 'https://schema.org/InStock', 'url': url} for k in pr['plans']]})
    if p.get('article'):
        a = p['article']
        graph.append({'@type': 'BlogPosting', 'headline': p['title'], 'description': meta_desc(src), 'url': url,
                      'mainEntityOfPage': url, 'image': URL + a['image'], 'datePublished': a['published'],
                      'dateModified': lastmod(p['file']) or a['published'], 'author': {'@id': URL + '/#org'}, 'publisher': {'@id': URL + '/#org'}})
    qa = faqs(src)
    if qa:
        graph.append({'@type': 'FAQPage', 'mainEntity': [
            {'@type': 'Question', 'name': q, 'acceptedAnswer': {'@type': 'Answer', 'text': a}} for q, a in qa]})
    return json.dumps({'@context': 'https://schema.org', '@graph': graph}, ensure_ascii=False, indent=1).replace('</', '<\\/')

def head_block(path, p, src):
    url = URL + ('/404.html' if path == '/404' else path)
    title = f'{BRAND} · {p["title"]}'
    og_desc = re.search(r'<!-- og:description: (.*?) -->', src)
    og_desc = og_desc.group(1) if og_desc else meta_desc(src)
    img = f'{URL}/assets/og/{p["og"]}.jpg'
    lines = []
    if p.get('noindex'): lines.append('<meta name="robots" content="noindex">')
    else: lines.append(f'<link rel="canonical" href="{url}">')
    lines += [f'<meta property="og:site_name" content="{e(BRAND)}">',
              f'<meta property="og:type" content="website">',
              f'<meta property="og:url" content="{url}">',
              f'<meta property="og:title" content="{e(title)}">',
              f'<meta property="og:description" content="{e(og_desc)}">',
              f'<meta property="og:image" content="{img}">',
              '<meta property="og:image:width" content="1200">',
              '<meta property="og:image:height" content="630">',
              '<meta name="twitter:card" content="summary_large_image">']
    if not p.get('noindex'):
        lines.append(f'<script type="application/ld+json">\n{jsonld(path, p, src)}\n</script>')
    return '<!-- seo:start (written by tools/seo.py, edit there) -->\n' + '\n'.join(lines) + '\n<!-- seo:end -->'

def header_html():
    links = ''.join(f'<li><a href="{h}">{t}</a></li>' for h, t in NAV)
    return (f'<header id="top"><div class="wrap hd"><a class="brand" href="/" data-brand>{e(BRAND)}</a>'
            f'<nav aria-label="Main" id="mainnav"><ul>{links}</ul></nav><a class="btn" href="/shop/">Get started</a></div></header>')

def footer_html():
    return ('<footer><div class="wrap"><div class="ft">'
            f'<div><a class="brand" href="/" data-brand>{e(BRAND)}</a><p>Painted wedding websites your guests walk through, sent with one link.</p></div>'
            '<ul><li><a href="/shop/">Shop</a></li><li><a href="/shop/the-villa/">The Villa</a></li><li><a href="/shop/the-pearl-beach/">The Pearl Beach</a></li><li><a href="/shop/the-amalfi/">The Amalfi</a></li>'
            '<li><a href="/shop/custom/">Custom</a></li><li><a href="/quiz/">Find your scene</a></li><li><a href="/#pricing">Pricing</a></li>'
            f'<li><a href="/#faq">FAQ</a></li><li><a href="/blog/">Journal</a></li><li><a href="/partners/">For planners</a></li><li><a href="{DEMO}">Live demo</a></li>'
            '<li><a href="/terms/">Terms</a></li><li><a href="/privacy/">Privacy</a></li><li><a href="/refunds/">Refunds</a></li></ul>'
            '</div></div></footer>')

def rewrite(path, p):
    f = ROOT / p['file']
    src = f.read_text()
    src = re.sub(r'<title>.*?</title>', f'<title>{e(BRAND)} · {e(p["title"])}</title>', src, count=1)
    # first run: move a hand-written og:description into a note, drop the old loose tags
    m = re.search(r'\n<meta property="og:description" content="([^"]*)">', src)
    if m and 'seo:start' not in src:
        src = src.replace(m.group(0), f'\n<!-- og:description: {m.group(1)} -->')
    src = re.sub(r'\n<meta (property="og:[^"]*"|name="twitter:[^"]*"|name="robots") content="[^"]*">', '', src)
    src = re.sub(r'\n<link rel="canonical"[^>]*>', '', src)
    block = head_block(path, p, src)
    if 'seo:start' in src:
        src = re.sub(r'<!-- seo:start.*?<!-- seo:end -->', lambda _: block, src, flags=re.S)
    else:
        src = re.sub(r'(<meta name="description"[^>]*>|<title>.*?</title>)', lambda m: m.group(1) + '\n' + block, src, count=1)
    # crawlable header and footer: site.js swaps these for the live versions when the page loads
    src = re.sub(r'<div id="site-header">.*?</div><!--/site-header-->|<div id="site-header"></div>',
                 lambda _: f'<div id="site-header">{header_html()}</div><!--/site-header-->', src, flags=re.S)
    src = re.sub(r'<div id="site-footer">.*?</div><!--/site-footer-->|<div id="site-footer"></div>',
                 lambda _: f'<div id="site-footer">{footer_html()}</div><!--/site-footer-->', src, flags=re.S)
    src = re.sub(r'(<[^>]*\bdata-brand\b[^>]*>)[^<]*(</)', lambda m: m.group(1) + e(BRAND) + m.group(2), src)
    f.write_text(src)

def crawl_files():
    urls = [(path, p) for path, p in PAGES.items() if not p.get('noindex')]
    sm = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for path, p in urls:
        lm = lastmod(p['file'])
        sm.append(f'  <url><loc>{URL}{path}</loc>' + (f'<lastmod>{lm}</lastmod>' if lm else '') + '</url>')
    sm.append('</urlset>')
    (ROOT / 'sitemap.xml').write_text('\n'.join(sm) + '\n')
    (ROOT / 'robots.txt').write_text(
        '# Every search engine and AI assistant is welcome to read the store.\n'
        'User-agent: *\nAllow: /\nDisallow: /backend/\nDisallow: /order/\n\n'
        f'Sitemap: {URL}/sitemap.xml\n')
    lines = [f'# {BRAND}', '', f'> {SUMMARY}', '',
             'Plans (USD, one payment, online for 12 months): '
             + ', '.join(f'{PLAN_NAMES[k]} ${v}' for k, v in PRICES.items()) + '.', '', '## Pages', '']
    for path, p in urls:
        lines.append(f'- [{p["title"]}]({URL}{path}): {meta_desc((ROOT / p["file"]).read_text())}')
    lines += ['', '## Live demo', '', f'- [The Villa, as guests see it]({DEMO})', '']
    (ROOT / 'llms.txt').write_text('\n'.join(lines))
    (ROOT / f'{INDEXNOW_KEY}.txt').write_text(INDEXNOW_KEY)

def check():
    bad, seen = [], {}
    for path, p in PAGES.items():
        src = (ROOT / p['file']).read_text()
        d = meta_desc(src)
        if not p.get('noindex'):
            if not 110 <= len(d) <= 160: bad.append(f'{path}: description is {len(d)} characters (aim for 110–160)')
            if d in seen: bad.append(f'{path}: same description as {seen[d]}')
            seen[d] = path
            if 'rel="canonical"' not in src: bad.append(f'{path}: no canonical (run tools/seo.py)')
        h1 = len(re.findall(r'<h1[\s>]', src))
        if h1 != 1: bad.append(f'{path}: {h1} H1 headings (needs exactly 1)')
        for m in re.finditer(r'<script type="application/ld\+json">(.*?)</script>', src, re.S):
            try: json.loads(m.group(1).replace('<\\/', '</'))
            except ValueError as err: bad.append(f'{path}: structured data is not valid JSON ({err})')
        for img in re.findall(r'<img\b[^>]*>', src):
            if 'alt=' not in img: bad.append(f'{path}: image without alt: {img[:70]}')
        if not (ROOT / f'assets/og/{p["og"]}.jpg').exists(): bad.append(f'{path}: missing assets/og/{p["og"]}.jpg')
    print('\n'.join(bad) if bad else f'All {len(PAGES)} pages pass.')
    return not bad

if __name__ == '__main__':
    if '--check' not in sys.argv:
        for path, p in PAGES.items(): rewrite(path, p)
        crawl_files()
    sys.exit(0 if check() else 1)
