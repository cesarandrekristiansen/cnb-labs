# CNB Labs: oppdaterer tallene i appen.
# Alt lagres kryptert: state.enc (rådata) og data.enc (det appen viser).
# Koden leses fra miljøvariabelen CNB_LAB_KODE. Den skal aldri skrives i en fil i repoet.
#
#   python3 verktoy/cnb.py hent                      -> pakker ut state.enc til /tmp/cnb
#   python3 verktoy/cnb.py shopify salg.json ordre.txt [kampanjer.json]
#   python3 verktoy/cnb.py annonser annonser.json
#   python3 verktoy/cnb.py tiktok poster.json [innsikt.txt]
#   python3 verktoy/cnb.py kundeservice saker.json   -> e-postsaker (retur, bytte, grunn, størrelse)
#   python3 verktoy/cnb.py lager lager.json          -> lager fra Shopify + varer på vei
#   python3 verktoy/cnb.py lag [ÅÅÅÅ-MM-DD]         -> bygger og krypterer data.enc og state.enc
#   python3 verktoy/cnb.py status                    -> viser når hver del sist ble oppdatert
import os, sys, json, gzip, hashlib, subprocess, datetime as dt
from zoneinfo import ZoneInfo
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W = '/tmp/cnb'
SALT = bytes.fromhex('c7a1e95b3f0d4a6e8b2c1d7f9e0a3b5c')  # fast salt: ikke endre, ellers må koden skrives inn på nytt
Z = ZoneInfo('Europe/Oslo')
USD = 9.41
INNKJOP = {'h': 180.0, 'j': 35 * USD}      # kr per hettegenser / jeans
LISTEPRIS = {'h': 999, 'j': 1279}
TOLL, FRAKT_PAKKE, GEBYR, META_ANDEL = 0.107, 13.64 * 11.7, 0.025, 0.10
SETT = ['videoer', 'kurver', 'regler', 'uker', 'annonser', 'ideer', 'brief', 'ordre', 'dager']


def key():
    return hashlib.pbkdf2_hmac('sha256', os.environ['CNB_LAB_KODE'].encode(), SALT, 250000, 32)

def les_enc(path):
    b = open(path, 'rb').read()
    return json.loads(gzip.decompress(AESGCM(key()).decrypt(b[16:28], b[28:], None)))

def skriv_enc(path, obj):
    iv = os.urandom(12)
    raw = gzip.compress(json.dumps(obj, ensure_ascii=False).encode(), 9)
    open(path, 'wb').write(SALT + iv + AESGCM(key()).encrypt(iv, raw, None))

def jl(n): return json.load(open(os.path.join(W, n)))
def js(n, o): json.dump(o, open(os.path.join(W, n), 'w'), ensure_ascii=False)
def idag(): return dt.datetime.now(Z).date().isoformat()

def meta_les():
    p = os.path.join(W, 'meta.json')
    return json.load(open(p)) if os.path.exists(p) else {}
def meta_sett(k):
    m = meta_les(); m[k] = dt.datetime.now(Z).strftime('%Y-%m-%d %H:%M'); js('meta.json', m)


def hent():
    os.makedirs(W, exist_ok=True)
    st = les_enc(os.path.join(REPO, 'state.enc'))
    for n, v in st['filer'].items():
        if n.endswith('.txt'): open(os.path.join(W, n), 'w').write(v)
        else: js(n, v)
    js('meta.json', st.get('meta', {}))
    print('Pakket ut til', W, ':', ', '.join(sorted(st['filer'])))


def kilde(first, last):
    v = [first or '', last or '']
    for s in v:
        p = s.split('/')
        if s.startswith('utm:tiktok/') and len(p) > 1 and p[1] in ('paid', 'video_ad', 'cpc'): return 'tiktok_annonse'
    for s in v:
        p = s.split('/')
        if p[0] in ('utm:facebook', 'utm:fb', 'utm:ig', 'utm:instagram', 'utm:meta') and len(p) > 1 and p[1] in ('paid', 'cpc'): return 'meta_annonse'
    if any('tiktok' in s for s in v): return 'tiktok_organisk'
    if any(k in s for s in v for k in ('instagram', 'facebook')): return 'ig_fb_organisk'
    return 'annet'

def regn_dag(r, od):
    h, j, n = r.get('hettegensere') or 0, r.get('jeans') or 0, r.get('ordre') or 0
    oms, mva = r.get('omsetning') or 0, r.get('mva') or 0
    for k in ['tiktok_annonse', 'meta_annonse', 'tiktok_organisk', 'ig_fb_organisk', 'annet']:
        r['salg_' + k] = sum(1 for x in od if kilde(x['first'], x['last']) == k)
        r['kr_' + k] = round(sum(x['tot'] for x in od if kilde(x['first'], x['last']) == k), 2)
    meta = [x for x in od if kilde(x['first'], x['last']) == 'meta_annonse']
    r['meta_provisjon'] = round(sum(META_ANDEL * (LISTEPRIS['h'] * x.get('h', 0) + LISTEPRIS['j'] * x.get('j', 0)) for x in meta), 2)
    r['innkjop'] = round(h * INNKJOP['h'] + j * INNKJOP['j'], 2)
    r['toll'] = round(r['innkjop'] * TOLL, 2)
    r['frakt'] = round(n * FRAKT_PAKKE, 2)
    r['gebyr'] = round(oms * GEBYR, 2)
    r['varekost'] = round(r['innkjop'] + r['toll'] + r['frakt'] + r['gebyr'] + r['meta_provisjon'], 2)
    r['igjen_for_annonser'] = round(oms - mva - r['varekost'], 2)
    a = [x for x in (r.get('tiktok_annonser'), r.get('meta_annonser')) if x is not None]
    r['annonser'] = round(sum(a), 2) if a else None
    r['igjen_etter_annonser'] = round(r['igjen_for_annonser'] - r['annonser'], 2) if r['annonser'] is not None else None

def ny_dag(mal, d):
    r = {k: None for k in mal}; r['dato'] = d
    return r

def shopify(salg_fil, ordre_fil, kamp_fil=None):
    """salg.json: {"YYYY-MM-DD": {"omsetning":x,"mva":x,"ordre":n,"hettegensere":n,"jeans":n}, ...}
    ordre.txt: én linje per ordre: nr|createdAt(UTC ISO)|beløp|hettegensere|jeans|first|last|koder(kommaseparert)
      first/last = "utm:<source>/<medium>/<campaign>" når besøket har utm, ellers kilden med små bokstaver ("direct", "google"), eller tomt.
    kampanjer.json (valgfri): [{"utm_source":..,"utm_campaign":..,"besok":n,"la_i_kurv":n,"fullforte_kjop_shopify":n}]"""
    salg = json.load(open(salg_fil))
    o = {x['n']: x for x in jl('orders_raw.json')}
    for ln in open(ordre_fil, encoding='utf-8'):
        ln = ln.strip()
        if not ln: continue
        f = ln.split('|')
        n, t, tot, h, j = f[0], f[1], f[2], f[3], f[4]
        first = f[5] if len(f) > 5 else ''; last = f[6] if len(f) > 6 else ''
        koder = [k for k in (f[7] if len(f) > 7 else '').split(',') if k]
        n = n if n.startswith('#') else '#' + n
        d = dt.datetime.fromisoformat(t.replace('Z', '+00:00')).astimezone(Z).date().isoformat()
        o[n] = {'n': n, 't': t, 'tot': float(tot), 'h': int(h), 'j': int(j), 'first': first, 'last': last, 'codes': koder, 'date': d}
    L = sorted(o.values(), key=lambda x: x['t']); js('orders_raw.json', L)
    D = jl('dager.json'); rows = D['rows']; by = {r['dato']: r for r in rows}
    mal = list(rows[-1].keys())
    for d, v in salg.items():
        r = by.get(d) or ny_dag(mal, d)
        if d not in by: rows.append(r); by[d] = r
        r.update({k: v[k] for k in ('omsetning', 'mva', 'ordre', 'hettegensere', 'jeans') if k in v})
        regn_dag(r, [x for x in L if x['date'] == d])
    rows.sort(key=lambda r: r['dato']); js('dager.json', D)
    if kamp_fil:
        K = jl('kampanjer.json'); kr = K['rows']
        for s in json.load(open(kamp_fil)):
            src = (s.get('utm_source') or '').lower()
            plat = 'TikTok' if 'tiktok' in src else 'Meta' if src in ('facebook', 'fb', 'ig', 'instagram', 'meta') else None
            if not plat or not s.get('utm_campaign'): continue
            row = next((r for r in kr if r['plattform'] == plat and r['kampanje_id'] == s['utm_campaign']), None)
            if not row:
                row = {'plattform': plat, 'kampanje_id': s['utm_campaign'], 'kampanje': s['utm_campaign'].replace('_', ' '), 'besok': 0, 'la_i_kurv': 0,
                       'fullforte_kjop_shopify': 0, 'ordre': 0, 'omsetning': 0, 'forste_salg': '', 'siste_salg': '', 'brukt': None, 'tiktok_roas': None, 'tiktok_kjop': None}
                kr.append(row)
            for k in ('besok', 'la_i_kurv', 'fullforte_kjop_shopify'):
                if s.get(k) is not None: row[k] = s[k]
        # ordre og omsetning per kampanje, regnet fra alle ordre (betalt kilde vinner)
        for r in kr:
            if r['plattform'] not in ('TikTok', 'Meta'): continue
            mine = []
            for x in L:
                k = kilde(x['first'], x['last'])
                if (r['plattform'] == 'TikTok' and k != 'tiktok_annonse') or (r['plattform'] == 'Meta' and k != 'meta_annonse'): continue
                camp = None
                for s in (x['last'], x['first']):
                    p = s.split('/')
                    if s.startswith('utm:') and len(p) >= 3 and p[1] in ('paid', 'video_ad', 'cpc'): camp = '/'.join(p[2:]); break
                if camp == r['kampanje_id']: mine.append(x)
            if mine:
                r['ordre'] = len(mine); r['omsetning'] = round(sum(x['tot'] for x in mine), 2)
                r['forste_salg'] = min(x['date'] for x in mine); r['siste_salg'] = max(x['date'] for x in mine)
        js('kampanjer.json', K)
    meta_sett('shopify'); print('Shopify oppdatert:', ', '.join(sorted(salg)), '|', len(L), 'ordre totalt')


def annonser(fil):
    """annonser.json: {"dager": {"YYYY-MM-DD": {"tiktok": kr|null, "meta": kr|null}},
                       "kampanjer": [{"plattform":"TikTok"|"Meta","navn":..,"id":(valgfri),"brukt":kr,"roas":x|null,"kjop":n|null}]}"""
    a = json.load(open(fil))
    D = jl('dager.json'); rows = D['rows']; by = {r['dato']: r for r in rows}; mal = list(rows[-1].keys())
    L = jl('orders_raw.json')
    for d, v in (a.get('dager') or {}).items():
        r = by.get(d) or ny_dag(mal, d)
        if d not in by: rows.append(r); by[d] = r
        if v.get('tiktok') is not None: r['tiktok_annonser'] = round(v['tiktok'], 2)
        if v.get('meta') is not None: r['meta_annonser'] = round(v['meta'], 2)
        regn_dag(r, [x for x in L if x['date'] == d])
    rows.sort(key=lambda r: r['dato']); js('dager.json', D)
    K = jl('kampanjer.json'); kr = K['rows']
    for c in a.get('kampanjer') or []:
        if (c.get('brukt') or 0) < 1: continue
        ids = {str(c.get('id') or ''), c.get('navn') or ''} - {''}
        row = next((r for r in kr if r['plattform'] == c['plattform'] and (r['kampanje_id'] in ids or r.get('kampanje') == c.get('navn'))), None)
        if not row:
            row = {'plattform': c['plattform'], 'kampanje_id': str(c.get('id') or c['navn']), 'kampanje': c['navn'], 'besok': None, 'la_i_kurv': None,
                   'fullforte_kjop_shopify': None, 'ordre': None, 'omsetning': None, 'forste_salg': '', 'siste_salg': '', 'brukt': None, 'tiktok_roas': None, 'tiktok_kjop': None}
            kr.append(row)
        row['kampanje'] = c.get('navn') or row['kampanje']
        row['brukt'] = round(c['brukt'], 2)
        if c['plattform'] == 'TikTok':
            row['tiktok_roas'] = c.get('roas'); row['tiktok_kjop'] = c.get('kjop')
    js('kampanjer.json', K)
    meta_sett('annonser'); print('Annonser oppdatert:', len(a.get('dager') or {}), 'dager,', len(a.get('kampanjer') or []), 'kampanjer')


import re
def kategori(tekst):
    t = (tekst or '').lower()
    for kat, rx in [('Intervju / spørsmål', r'intervju|hva (synes|syntes|tenker|slags)|liker du|eller (bootcut|skinny)'), ('Giveaway', r'giveaway|twix'),
                    ('Hettegenser', r'hoodie|hettegenser'), ('Venteliste', r'venteliste|ventelista|vente liste|waitlist|waltlist'),
                    ('Rabatt / tilbud', r'black|15 ?%|% off|rabatt|billigste|cheapest|hidden|hemmelig|20 ?%'), ('Drop / lansering', r'dropp|drop|lanser|18:00|salget åpner|restock'),
                    ('Samarbeid', r'@'), ('Jeans / produkt', r'bootcut|jeans|bukse|selvedge|bio')]:
        if re.search(rx, t): return kat
    return 'Annet'

def tiktok(poster_fil, innsikt_fil=None):
    """poster.json: [{"id","dato","klokke","type","lengde","tekst","views","likes","kommentarer"}] (alle eller bare nye/endrede)
    innsikt.txt: linjer i samme format som video_insights.txt, bare for videoene som er hentet nå (erstatter gamle linjer med samme id)."""
    P = jl('poster.json'); by = {r['id']: r for r in P['rows']}
    for p in json.load(open(poster_fil)):
        r = by.get(p['id']) or {'id': p['id'], 'plattform': 'TikTok', 'lenke': 'https://www.tiktok.com/@cesarnoirblix/video/' + p['id']}
        r.update({k: v for k, v in p.items() if v is not None})
        if not r.get('kategori') or 'tekst' in p: r['kategori'] = kategori(r.get('tekst'))
        by[p['id']] = r
    rows = list(by.values())
    # vurdering mot videoer ±15 dager
    for r in rows:
        d0 = dt.date.fromisoformat(r['dato'])
        nb = sorted(q['views'] for q in rows if abs((dt.date.fromisoformat(q['dato']) - d0).days) <= 15)
        m = nb[len(nb) // 2] if len(nb) % 2 else (nb[len(nb) // 2 - 1] + nb[len(nb) // 2]) / 2
        r['vanlig_views'] = round(m) if m else None
        r['ganger_vanlig'] = round(r['views'] / m, 2) if m else None
        g = r['ganger_vanlig']
        r['vurdering'] = 'For tidlig' if (dt.date.fromisoformat(idag()) - d0).days < 2 else 'Bra' if g and g >= 1.5 else 'Dårlig' if g is not None and g < 0.6 else 'Greit'
    rows.sort(key=lambda r: (r['dato'], r.get('klokke') or ''), reverse=True)
    P['rows'] = rows; js('poster.json', P)
    D = jl('dager.json')
    cnt = {}
    for r in rows: cnt[r['dato']] = cnt.get(r['dato'], 0) + 1
    for r in D['rows']: r['poster'] = cnt.get(r['dato'], 0)
    js('dager.json', D)
    if innsikt_fil:
        old = {}
        for ln in open(os.path.join(W, 'video_insights.txt'), encoding='utf-8'):
            if ln.strip(): old[ln.split('|', 1)[0]] = ln.rstrip('\n')
        for ln in open(innsikt_fil, encoding='utf-8'):
            if ln.strip(): old[ln.split('|', 1)[0]] = ln.rstrip('\n')
        open(os.path.join(W, 'video_insights.txt'), 'w', encoding='utf-8').write('\n'.join(old.values()) + '\n')
    meta_sett('tiktok'); print('TikTok oppdatert:', len(rows), 'poster')


def lag(dato=None):
    dato = dato or idag()
    subprocess.run([sys.executable, os.path.join(REPO, 'verktoy', 'bygg_lab.py'), W, dato], check=True)
    b = {n: json.load(open(os.path.join(W, n + '.json')))['rows'] for n in SETT if n != 'dager'}
    b['dager'] = jl('dager.json')['rows']
    if not b['videoer'] or not b['ordre']: sys.exit('Stopper: videoer eller ordre er tom.')
    m = meta_les()
    b['laget'] = dato
    b['kilder'] = m
    for n in ('kamp7', 'tiltak'):
        p = os.path.join(W, n + '.json')
        if os.path.exists(p): b[n] = json.load(open(p))
    if isinstance(b.get('kamp7'), dict): b['kamp7_periode'] = {k: b['kamp7'].get(k) for k in ('fra', 'til')}; b['kamp7'] = b['kamp7'].get('kampanjer', [])
    pl = os.path.join(W, 'lager.json')
    if os.path.exists(pl):
        LG = json.load(open(pl)); b['lager'] = LG.get('varer') or []; b['forsendelser'] = LG.get('forsendelser') or []; b['lager_info'] = [{'oppdatert': LG.get('oppdatert')}]
    pk = os.path.join(W, 'kundeservice.json')
    if os.path.exists(pk):
        K = json.load(open(pk)); b['ks'] = K['saker']; b['ks_info'] = [{'sjekket': K.get('sjekket')}]
    skriv_enc(os.path.join(REPO, 'data.enc'), b)
    filer = {n: jl(n) for n in ('poster.json', 'kampanjer.json', 'orders_raw.json', 'ordre.json', 'dager.json') + tuple(x for x in ('kamp7.json', 'tiltak.json', 'kundeservice.json', 'lager.json') if os.path.exists(os.path.join(W, x)))}
    filer['video_insights.txt'] = open(os.path.join(W, 'video_insights.txt'), encoding='utf-8').read()
    skriv_enc(os.path.join(REPO, 'state.enc'), {'filer': filer, 'meta': m})
    # sjekk
    t = les_enc(os.path.join(REPO, 'data.enc'))
    print('data.enc OK:', t['laget'], len(t['ordre']), 'ordre,', len(t['videoer']), 'videoer | sist:', m)


def kamp7(fil):
    """kamp7.json: {"fra":"YYYY-MM-DD","til":"YYYY-MM-DD","kampanjer":[{"plattform","navn","status","budsjett","brukt","roas","kjop","visninger","klikk","ctr","cpm"}]}"""
    js('kamp7.json', json.load(open(fil))); meta_sett('kamp7'); print('Kampanjer siste 7 dager lagret')

def tiltak(fil):
    """tiltak.json: [{"tid":"YYYY-MM-DD HH:MM","plattform","navn","hva":"Skrudd av"|..., "hvorfor": "..."}] -> legges til i loggen"""
    p = os.path.join(W, 'tiltak.json'); old = json.load(open(p)) if os.path.exists(p) else []
    old = (json.load(open(fil)) + old)[:200]; js('tiltak.json', old); print(len(old), 'tiltak i loggen')

KS_TYPER = ['Retur', 'Bytte', 'Kansellering', 'Spørsmål om størrelse', 'Levering / hvor er pakken', 'Rabatt / betaling', 'Annet']
KS_GRUNNER = ['For liten / trang', 'For stor', 'For kort', 'For lang', 'Bestilte feil størrelse', 'Passformen / likte ikke modellen',
              'Ødelagt / feil på varen', 'Feil vare sendt', 'Ombestemt seg', 'Ukjent']

def kundeservice(fil):
    """kundeservice.json: {"sjekket": "YYYY-MM-DD HH:MM" (valgfri), "saker": [{
         "id": Gmail-tråd-id, "dato": "YYYY-MM-DD" (første kundemail), "sist": "YYYY-MM-DD" (siste melding),
         "type": en av KS_TYPER, "grunn": en av KS_GRUNNER (bare retur/bytte/kansellering, ellers null),
         "ordre": "#1234" eller "", "produkt": "Jeans" | "Hettegenser" | "Begge" | "Ukjent",
         "strl": "30x32" eller "", "ny_strl": ønsket størrelse ved bytte eller "",
         "kort": én kort setning om saken (ingen navn, e-post eller adresse),
         "apen": true hvis kunden venter på svar fra oss, "kilde": "kundeservice@" | "hei@", "lenke": Gmail viewUrl}]}
    Saker med samme id oppdateres, nye legges til. Navn og e-postadresser lagres aldri."""
    ny = json.load(open(fil))
    p = os.path.join(W, 'kundeservice.json')
    K = json.load(open(p)) if os.path.exists(p) else {'saker': []}
    by = {s['id']: s for s in K['saker']}
    for s in ny.get('saker') or []:
        if s.get('type') not in KS_TYPER: s['type'] = 'Annet'
        if s['type'] in ('Retur', 'Bytte', 'Kansellering'):
            if s.get('grunn') not in KS_GRUNNER: s['grunn'] = 'Ukjent'
        else: s['grunn'] = None
        for k in ('navn', 'epost', 'email', 'adresse'): s.pop(k, None)
        by[s['id']] = {**by.get(s['id'], {}), **s}
    K['saker'] = sorted(by.values(), key=lambda s: (s.get('sist') or s['dato'], s['dato']), reverse=True)
    K['sjekket'] = ny.get('sjekket') or dt.datetime.now(Z).strftime('%Y-%m-%d %H:%M')
    js('kundeservice.json', K); meta_sett('kundeservice')
    print('Kundeservice:', len(K['saker']), 'saker,', sum(1 for s in K['saker'] if s.get('apen')), 'venter på svar')

def lager(fil):
    """lager.json: {"oppdatert": "YYYY-MM-DD HH:MM" (valgfri),
         "varer": [{"key": "Jeans 30x32" | "Hoodie S" ..., "produkt", "str", "i_shopify": available (kan være minus), "leveringstid": "1–2 uker" | "På lager"}]  (alle aktive varianter, fra Shopify),
         "forsendelser": [{"id", "status": "vei" | "mottatt", "dato": "YYYY-MM-DD" (når de kommer), "notat", "rader": [{"key", "antall"}]}]}
    "varer" erstatter alt. "forsendelser" med samme id oppdateres, nye legges til. Mottatte eldre enn 30 dager fjernes."""
    ny = json.load(open(fil))
    p = os.path.join(W, 'lager.json')
    L = json.load(open(p)) if os.path.exists(p) else {'varer': [], 'forsendelser': []}
    if ny.get('varer') is not None: L['varer'] = ny['varer']
    by = {f['id']: f for f in L.get('forsendelser') or []}
    for f in ny.get('forsendelser') or []: by[f['id']] = {**by.get(f['id'], {}), **f}
    grense = (dt.datetime.now(Z).date() - dt.timedelta(days=30)).isoformat()
    L['forsendelser'] = sorted([f for f in by.values() if not (f.get('status') == 'mottatt' and (f.get('dato') or '') < grense)], key=lambda f: f.get('dato') or '')
    L['oppdatert'] = ny.get('oppdatert') or dt.datetime.now(Z).strftime('%Y-%m-%d %H:%M')
    js('lager.json', L); meta_sett('lager')
    print('Lager:', len(L['varer']), 'varianter,', sum(1 for f in L['forsendelser'] if f.get('status') != 'mottatt'), 'forsendelser på vei')

def status():
    st = les_enc(os.path.join(REPO, 'state.enc'))
    print(json.dumps(st.get('meta', {}), ensure_ascii=False))


if __name__ == '__main__':
    c = sys.argv[1] if len(sys.argv) > 1 else ''
    if c == 'hent': hent()
    elif c == 'shopify': shopify(*sys.argv[2:5])
    elif c == 'annonser': annonser(sys.argv[2])
    elif c == 'tiktok': tiktok(*sys.argv[2:4])
    elif c == 'lag': lag(*(sys.argv[2:3]))
    elif c == 'kamp7': kamp7(sys.argv[2])
    elif c == 'tiltak': tiltak(sys.argv[2])
    elif c == 'kundeservice': kundeservice(sys.argv[2])
    elif c == 'lager': lager(sys.argv[2])
    elif c == 'status': status()
    else: print(__doc__ or open(__file__).read().split('\nimport')[0])
