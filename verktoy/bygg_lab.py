# Bygger CNB Lab: én rad per TikTok-video med "Video-DNA", seertid-kurve og diagnose,
# pluss regelbok, ukestrend, ideer, annonse-dom og dagens brief.
# Inndata (i mappen D):
#   video_insights.txt  id|lengde_s|views|likes|kommentarer|delinger|lagringer|snitt_sett_s|fullfort_%|nye_folgere|fyp_%|profil_%|sok_%|kurve_lengde|kurve(sampler)|hashtags
#   poster.json         fra CNB (dato, klokke, tekst, kategori)
#   kampanjer.json      fra CNB (Shopify-besøk/kurv/ordre per annonsekampanje, brukt=kost når kjent)
import json, os, re, sys, statistics as st, datetime as dt
D = sys.argv[1] if len(sys.argv) > 1 else '.'
I_DAG = dt.date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else dt.date.today()
P = {p['id']: p for p in json.load(open(os.path.join(D, 'poster.json')))['rows']}
KAMP = json.load(open(os.path.join(D, 'kampanjer.json')))['rows']
UKEDAG = ['man', 'tir', 'ons', 'tor', 'fre', 'lør', 'søn']

def num(x): return float(x) if x not in ('', None) else None
def med(xs):
    xs = [x for x in xs if x is not None]
    return st.median(xs) if xs else None
def sek_index(n):  # hvilke sekunder kurve-punktene står for
    if n == 0: return []
    idx = [i for i in range(n) if i <= 10 or i % 5 == 0 or i == n - 1]
    return idx

V = []
for ln in open(os.path.join(D, 'video_insights.txt'), encoding='utf-8'):
    f = ln.rstrip('\n').split('|')
    if len(f) < 16: continue
    i, d, pl, lk, cm, sh, sv, aw, fin, nf, fy, pr, se, rl, rp, ht = f[:16]
    p = P.get(i)
    if not p: continue
    pts = [int(x) for x in rp.split(',')] if rp else []
    xs = sek_index(int(rl))
    if len(xs) != len(pts): xs = list(range(len(pts)))
    V.append(dict(id=i, dur=num(d) or 0, views=int(pl), likes=int(lk), kommentarer=int(cm), delinger=int(sh), lagringer=int(sv),
                  snitt=num(aw), fin=num(fin), nf=num(nf), fyp=num(fy), profil=num(pr), sok=num(se), pts=pts, xs=xs, tags=ht,
                  dato=p['dato'], klokke=p.get('klokke', ''), tekst=p.get('tekst', ''), kat=p.get('kategori', 'Annet'), lenke=p.get('lenke', '')))

def hold(v, s):
    if s in v['xs']: return v['pts'][v['xs'].index(s)]
    return None

def fmt(v):
    t = (v['tags'] + ' ' + v['tekst']).lower()
    if 'interv' in t or v['kat'] == 'Intervju / spørsmål': return 'Intervju på gata'
    if v['kat'] in ('Venteliste', 'Drop / lansering'): return 'Lansering / venteliste'
    if re.search(r'couple|matching|kjæreste|girlfriend|gf\b', t): return 'Par / matching'
    if v['kat'] == 'Samarbeid': return 'Med kjent person'
    if v['kat'] == 'Rabatt / tilbud': return 'Rabatt-klipp'
    if v['kat'] == 'Giveaway': return 'Giveaway'
    if v['dur'] < 15: return 'Kort outfit-klipp'
    return 'Lengre video'

def lengde_gruppe(d):
    return 'Under 10 sek' if d < 10 else '10–20 sek' if d < 20 else '20–35 sek' if d < 35 else 'Over 35 sek'

def norsk(t): return bool(re.search(r'[æøå]|\b(jeg|ikke|og|på|det|hva|du|vi|dere|er|til|med)\b', t, re.I))
def teksttype(t):
    tl = t.lower()
    if '?' in t: return 'Spørsmål'
    if re.search(r'%|off\b|rabatt|cheapest|billig|black (month|week)', tl): return 'Rabatt'
    if 'bio' in tl and len(t) < 60: return 'Bare «in bio»'
    return 'Historie / annet'

for v in V:
    v['h1'], v['h2'], v['h3'] = hold(v, 1), hold(v, 2), hold(v, 3)
    v['format'] = fmt(v)
    v['lengde_gruppe'] = lengde_gruppe(v['dur'])
    v['sprak'] = 'Norsk' if norsk(v['tekst']) else 'Engelsk'
    v['teksttype'] = teksttype(v['tekst'])
    v['sett_pct'] = round(100 * v['snitt'] / v['dur']) if v['snitt'] and v['dur'] else None
    k = v['views'] / 1000 if v['views'] else None
    v['del_1000'] = round(v['delinger'] / k, 1) if k else None
    v['lagre_1000'] = round(v['lagringer'] / k, 1) if k else None
    v['like_1000'] = round(v['likes'] / k, 1) if k else None
    v['folg_1000'] = round(v['nf'] / k, 2) if k and v['nf'] is not None else None
    v['ukedag'] = UKEDAG[dt.date.fromisoformat(v['dato']).weekday()]

# vurdering: views mot midten av videoene lagt ut ±15 dager
for v in V:
    pd = dt.date.fromisoformat(v['dato'])
    nb = [q['views'] for q in V if abs((dt.date.fromisoformat(q['dato']) - pd).days) <= 15]
    m = med(nb)
    v['vanlig'] = round(m) if m else None
    v['ganger'] = round(v['views'] / m, 2) if m else None
    if (I_DAG - pd).days < 2: v['vurdering'] = 'For tidlig'
    elif v['ganger'] is None: v['vurdering'] = 'Greit'
    elif v['ganger'] >= 1.5: v['vurdering'] = 'Bra'
    elif v['ganger'] < 0.6: v['vurdering'] = 'Dårlig'
    else: v['vurdering'] = 'Greit'

ferdig = [v for v in V if v['vurdering'] != 'For tidlig' and v['h2'] is not None]
MED = {k: med([v[k] for v in ferdig]) for k in ['h1', 'h2', 'sett_pct', 'del_1000', 'lagre_1000', 'fyp', 'fin']}
MED_SETT = {g: med([v['sett_pct'] for v in ferdig if v['lengde_gruppe'] == g]) for g in set(v['lengde_gruppe'] for v in ferdig)}
TOPP_H2 = med([v['h2'] for v in ferdig if v['vurdering'] == 'Bra'])

def diagnose(v):
    plus, minus = [], []
    h2 = v['h2']
    if h2 is None:
        return 'Mangler seertid', [], [], 'Ingen kurve fra TikTok for denne.'
    if h2 >= 60: plus.append(f'Sterk start: {h2} % ser fortsatt etter 2 sekunder.')
    elif h2 >= 50: minus.append(f'Grei start, men ikke topp: {h2} % igjen etter 2 sek (vinnerne har rundt {round(TOPP_H2)} %).')
    else: minus.append(f'Svak start: bare {h2} % er igjen etter 2 sek. Folk blar forbi før de skjønner hva videoen er.')
    ms = MED_SETT.get(v['lengde_gruppe'])
    if v['sett_pct'] is not None and ms:
        if v['sett_pct'] >= ms * 1.15: plus.append(f'Folk ser mye av den: {v["sett_pct"]} % av lengden i snitt (vanlig {round(ms)} %).')
        elif v['sett_pct'] < ms * 0.8: minus.append(f'Folk faller av underveis: ser bare {v["sett_pct"]} % av lengden (vanlig {round(ms)} %).')
    if v['del_1000'] is not None and MED['del_1000']:
        if v['del_1000'] >= MED['del_1000'] * 1.8: plus.append(f'Blir delt mye: {v["del_1000"]} delinger per 1000 views (vanlig {MED["del_1000"]}).')
    if v['lagre_1000'] is not None and MED['lagre_1000'] and v['lagre_1000'] >= MED['lagre_1000'] * 1.8:
        plus.append(f'Blir lagret mye: {v["lagre_1000"]} per 1000 views.')
    if v['fyp'] is not None and v['fyp'] < 50:
        minus.append(f'TikTok sluttet å vise den til nye folk: bare {round(v["fyp"])} % av views kom fra «For deg», resten mest fra profilen.')
    if v['format'] == 'Rabatt-klipp' and v['vurdering'] != 'Bra':
        minus.append('Rabatt alene er ikke en grunn til å stoppe å scrolle. Prosent-tall hjelper bare når bildet allerede er spennende.')
    hoved = 'Starten' if h2 < 50 else ('Midten' if any('underveis' in m for m in minus) else ('Fungerer' if v['vurdering'] == 'Bra' else 'Ok'))
    return hoved, plus, minus, ''

VRI = {
    'Intervju på gata': 'Samme intervju, men start midt i det beste svaret med stor gul tekst. Spør noe folk blir uenige om, f.eks. «Bootcut eller skinny på kjæresten din?».',
    'Par / matching': 'Samme par-oppsett, men la jenta «style» gutten på 8 sek: hun plukker CNB, han tar den på. Tekst: «hun valgte fit’en min».',
    'Med kjent person': 'Ta med en annen kjent/morsom person, samme oppsett: dem først i bildet, produktet i sekund 2.',
    'Lansering / venteliste': 'Samme nedtelling, men vis folk (dere + venner) som gleder seg, ikke bare plagget. Si klokkeslett i første sekund.',
    'Kort outfit-klipp': 'Samme klipp, men med 2–3 personer i bildet og en morsom norsk tekst (meme-stil) i stedet for pen engelsk tekst.',
    'Rabatt-klipp': 'Bytt rabatt-teksten med en morsom eller relaterbar tekst, og ha flere folk i bildet. Rabatten kan stå i bio.',
    'Giveaway': 'Kjør giveaway som intervju: spør folk på gata «hva ville du gjort for en gratis CNB?».',
    'Lengre video': 'Klipp den ned til 20–30 sek og start med det mest spennende øyeblikket.',
}

rows = []
for v in V:
    hoved, plus, minus, _ = diagnose(v)
    rows.append({
        'id': v['id'], 'dato': v['dato'], 'klokke': v['klokke'], 'ukedag': v['ukedag'], 'tekst': v['tekst'], 'lenke': v['lenke'],
        'format': v['format'], 'kategori': v['kat'], 'lengde_s': v['dur'], 'lengde_gruppe': v['lengde_gruppe'], 'sprak': v['sprak'], 'teksttype': v['teksttype'],
        'hashtags': v['tags'], 'views': v['views'], 'likes': v['likes'], 'kommentarer': v['kommentarer'], 'delinger': v['delinger'], 'lagringer': v['lagringer'],
        'nye_folgere': v['nf'], 'snitt_sett_s': v['snitt'], 'sett_pct': v['sett_pct'], 'fullfort_pct': v['fin'],
        'hold_1s': v['h1'], 'hold_2s': v['h2'], 'hold_3s': v['h3'], 'fyp_pct': v['fyp'], 'profil_pct': v['profil'], 'sok_pct': v['sok'],
        'delinger_1000': v['del_1000'], 'lagringer_1000': v['lagre_1000'], 'likes_1000': v['like_1000'],
        'kurve': ','.join(map(str, v['pts'])), 'kurve_sek': ','.join(map(str, v['xs'])),
        'vanlig_views': v['vanlig'], 'ganger_vanlig': v['ganger'], 'vurdering': v['vurdering'],
        'problem': hoved, 'bra_ting': ' | '.join(plus), 'darlig_ting': ' | '.join(minus), 'vri': VRI.get(v['format'], ''),
        'annonse_kandidat': bool(v['h2'] is not None and v['h2'] >= 60 and (v['fin'] or 0) >= 25 and (I_DAG - dt.date.fromisoformat(v['dato'])).days <= 45),
    })
rows.sort(key=lambda r: (r['dato'], r['klokke']), reverse=True)


# ---------- Salg: én rad per ordre (for Salg-fanen) ----------
# orders_raw.json: [{n, t, tot, h, j, first, last, codes, date}] (nye ordre fra Shopify); ordre.json: forrige versjon (beholdes)
def salgskilde(o):
    v = ' '.join([o.get('first') or '', o.get('last') or '']).lower()
    if 'før sporing' in v: return 'Før sporing (aug–sep)', ''
    m = re.search(r'utm:tiktok/(paid|video_ad|cpc)/([^ ]*)', v)
    for x in (o.get('last') or '', o.get('first') or ''):
        mm = re.match(r'utm:tiktok/(paid|video_ad|cpc)/(.*)', x or '')
        if mm: return 'TikTok-annonse', mm.group(2)
        mm = re.match(r'utm:(facebook|fb|ig|instagram|meta)/(paid|cpc)/(.*)', x or '')
        if mm: return 'Meta-annonse', mm.group(3)
    if 'utm:tiktok' in v or 'tiktok.com' in v: return 'TikTok gratis (bio/video)', ''
    if re.search(r'utm:(ig|instagram|facebook|fb)/', v) or 'instagram' in v or 'facebook' in v: return 'Instagram/Facebook gratis', ''
    if 'omnisend' in v or 'email' in v: return 'E-post', ''
    if 'google' in v or 'bing' in v: return 'Google / søk', ''
    if any(k in v for k in ('chatgpt', 'onsk', 'gowish', 'snapchat', 'shop.app', 'shop_app')): return 'Andre nettsider', ''
    return 'Direkte / ukjent', ''
ORDRE = {}
_op = os.path.join(D, 'ordre.json')
if os.path.exists(_op):
    for r in json.load(open(_op))['rows']: ORDRE[r['nr']] = r
_rp = os.path.join(D, 'orders_raw.json')
if os.path.exists(_rp):
    for o in json.load(open(_rp)):
        k, kamp = salgskilde(o)
        ORDRE[o['n']] = {'nr': o['n'], 'dato': o['date'], 'kr': round(o['tot'], 2), 'hettegensere': o.get('h', 0), 'jeans': o.get('j', 0),
                         'kilde': k, 'kampanje': kamp.replace('_', ' '), 'rabattkode': (o.get('codes')[0].upper() if o.get('codes') else 'Ingen kode')}
ordre_rows = sorted(ORDRE.values(), key=lambda r: (r['dato'], r['nr']), reverse=True)

# fasit-kurver: første 10 sekunder
kurver = []
for s in range(0, 11):
    def m(group): return med([hold(v, s) for v in group])
    kurver.append({'sekund': s, 'bra': m([v for v in ferdig if v['vurdering'] == 'Bra']),
                   'greit': m([v for v in ferdig if v['vurdering'] == 'Greit']),
                   'darlig': m([v for v in ferdig if v['vurdering'] == 'Dårlig'])})

# regelbok
def gstat(f):
    L = [v for v in ferdig if f(v)]
    return len(L), med([v['views'] for v in L]), (round(100 * sum(v['vurdering'] == 'Bra' for v in L) / len(L)) if L else None)
def regel(nr, tittel, forklaring, a_lbl, fa, b_lbl, fb, eier, kilde='TikTok Studio'):
    na, ma, ba = gstat(fa); nb, mb, bb = gstat(fb)
    fak = round(ma / mb, 1) if ma and mb else None
    sikker = 'Sterk' if min(na, nb) >= 30 and fak and (fak >= 2 or fak <= 0.5) else 'Middels' if min(na, nb) >= 12 else 'Test videre'
    return {'nr': nr, 'regel': tittel, 'hvorfor': forklaring, 'a': a_lbl, 'a_views': round(ma) if ma else None, 'a_bra_pct': ba, 'a_antall': na,
            'b': b_lbl, 'b_views': round(mb) if mb else None, 'b_bra_pct': bb, 'b_antall': nb, 'ganger': fak, 'sikkerhet': sikker, 'eier': eier, 'kilde': kilde}

dagsposter = {}
for v in V: dagsposter[v['dato']] = dagsposter.get(v['dato'], 0) + 1
regler = [
    regel(1, 'De første 2 sekundene bestemmer alt',
          'TikTok tester hver video på noen få hundre folk. Blar de forbi med en gang, stopper TikTok å vise den. Holder starten, får den views.',
          'Minst 60 % ser etter 2 sek', lambda v: v['h2'] >= 60, 'Under 50 % ser etter 2 sek', lambda v: v['h2'] < 50, 'Noah'),
    regel(2, 'Intervju på gata slår vanlige klipp',
          'Et spørsmål og et ekte svar gjør at folk vil høre ferdig. Det gir lengre seertid og flere kommentarer.',
          'Intervju på gata', lambda v: v['format'] == 'Intervju på gata', 'Alt annet', lambda v: v['format'] != 'Intervju på gata', 'Noah'),
    regel(3, 'Norsk tekst slår engelsk',
          'Publikummet deres er norsk. Norsk tekst føles ekte og lokalt, engelsk føles som reklame.',
          'Norsk tekst', lambda v: v['sprak'] == 'Norsk', 'Engelsk tekst', lambda v: v['sprak'] == 'Engelsk', 'Noah'),
    regel(4, 'Rabatt-klipp floppet',
          '«15 % off in bio» gir ingen grunn til å stoppe. Folk må først bli nysgjerrige, så kan de se rabatten.',
          'Rabatt-klipp', lambda v: v['format'] == 'Rabatt-klipp', 'Alt annet', lambda v: v['format'] != 'Rabatt-klipp', 'Noah + Cesar'),
    regel(5, '20–35 sekunder slår under 10 sekunder',
          'Lengre videoer med en historie eller et intervju holder bedre. Korte klipp fungerer bare når første bilde er sterkt.',
          '20–35 sek', lambda v: v['lengde_gruppe'] == '20–35 sek', 'Under 10 sek', lambda v: v['lengde_gruppe'] == 'Under 10 sek', 'Noah'),
    regel(6, 'Spørsmål i teksten hjelper',
          'Et spørsmål får folk til å svare i kommentarene. Kommentarer sier til TikTok at videoen er verdt å vise.',
          'Spørsmål i teksten', lambda v: v['teksttype'] == 'Spørsmål', 'Bare «in bio»', lambda v: v['teksttype'] == 'Bare «in bio»', 'Noah'),
    regel(7, 'Maks 2 videoer per dag',
          'Mange like videoer samme dag konkurrerer med hverandre om de samme folkene.',
          'Dager med 1–2 videoer', lambda v: dagsposter[v['dato']] <= 2, 'Dager med 4+ videoer', lambda v: dagsposter[v['dato']] >= 4, 'Noah'),
]
regler.append({'nr': 8, 'regel': 'Flere folk i bildet slår én person alene',
               'hvorfor': 'Vi så på forsidene til de 24 beste og 24 dårligste korte videoene. Nesten alle vinnerne har 2+ personer, noe som skjer (snakker, går mot kamera, speil-selfie med jente), lyst bilde og stor tekst. Nesten alle floppene er én gutt alene, mørkt, rolig, med liten pen engelsk tekst.',
               'a': '2+ personer, lyst, noe skjer', 'a_views': None, 'a_bra_pct': None, 'a_antall': 24, 'b': 'Én person alene, mørkt', 'b_views': None, 'b_bra_pct': None, 'b_antall': 24,
               'ganger': None, 'sikkerhet': 'Sterk', 'eier': 'Noah', 'kilde': 'Forsidene til 48 videoer'})
regler.append({'nr': 9, 'regel': 'Samme plagg kan gi 2 000 eller 200 000 views',
               'hvorfor': '«CNB bootcuts in bio» ga 118 000 views én dag og 2 000 en annen. Teksten var nesten lik. Forskjellen var første bilde: vinneren holdt på 81 % etter 1 sek, floppen 57 %. Produktet er ikke problemet, starten er.',
               'a': 'Sterk start', 'a_views': 118784, 'a_bra_pct': None, 'a_antall': 1, 'b': 'Svak start', 'b_views': 2122, 'b_bra_pct': None, 'b_antall': 1,
               'ganger': 56.0, 'sikkerhet': 'Sterk', 'eier': 'Noah', 'kilde': 'TikTok Studio'})

# ukestrend
uker = {}
for v in ferdig:
    d = dt.date.fromisoformat(v['dato']); man = d - dt.timedelta(days=d.weekday())
    uker.setdefault(man.isoformat(), []).append(v)
ukerows = []
for u in sorted(uker):
    L = uker[u]; b = max(L, key=lambda v: v['views'])
    ukerows.append({'uke': u, 'videoer': len(L), 'median_views': round(med([v['views'] for v in L])), 'hold_2s': round(med([v['h2'] for v in L])),
                    'sterk_start_pct': round(100 * sum(v['h2'] >= 60 for v in L) / len(L)), 'beste_id': b['id'], 'beste_views': b['views'], 'beste_tekst': b['tekst'][:80]})

# annonser (Shopify-sporing; kost kommer når annonsekontoene er koblet til)
ann = []
# ROAS der en annonse går i null. Etter mva, innkjøp (18 USD hettegenser, 35 USD jeans), toll 10,7 %, frakt 13,64 euro per pakke
# og 2,5 % betalingsgebyr sitter CNB igjen med ca. 31 % av omsetningen (Shopify, okt–nov 2026) -> 1 / 0,31 = ca. 3,2.
# Meta-partneren tar i tillegg 10 % av full varepris (ca. 11 % av omsetningen) -> 1 / 0,20 = ca. 4,9.
BREAK_EVEN = {'TikTok': 3.2, 'Meta': 4.9}
for k in KAMP:
    b = k.get('besok'); o = k.get('ordre'); kv = k.get('la_i_kurv'); brukt = k.get('brukt'); oms = k.get('omsetning')
    rt = k.get('tiktok_roas')
    kurv = round(100 * kv / b, 1) if b else None; kjop = round(100 * (o or 0) / b, 2) if b else None
    rs = round(oms / brukt, 2) if brukt and oms is not None and brukt >= 1 else None
    be = BREAK_EVEN.get(k['plattform'], 3.2)
    if brukt and brukt >= 300 and (rs is not None or rt is not None):
        best = max(x for x in (rs, rt) if x is not None)
        tekst = f'Brukt {round(brukt):,} kr. '.replace(',', ' ') + (f'Shopify sporer ROAS {str(rs).replace(".", ",")}' if rs is not None else 'Shopify ser ikke kampanjen') + (f', TikTok sier {str(rt).replace(".", ",")}.' if rt is not None else '.')
        if best < be: dom, grunn = 'Stopp', 'Taper penger. ' + tekst
        elif rs is not None and rs >= be * 1.3: dom, grunn = 'Skaler', 'Tjener godt. ' + tekst + ' Øk budsjettet litt (20 %) og lag 2 nye varianter.'
        elif rs is not None and rs >= be: dom, grunn = 'Vinner', 'Tjener penger. ' + tekst
        else: dom, grunn = 'Usikker', 'Shopify ser for lite, TikTok sier over grensen. ' + tekst + f' Grensen for å tjene penger er ca. {str(be).replace(".", ",")}.'
    elif b is None: dom, grunn = 'Følg med', 'Shopify ser ikke denne kampanjen (lenken mangler kampanjenavn).'
    elif (o or 0) == 0 and b >= 150: dom, grunn = 'Stopp', f'{b} besøk og 0 salg.'
    elif kurv is not None and kurv < 1 and b >= 1000: dom, grunn = 'Feil klikk', f'Bare {kurv} % legger i kurv. Mange klikker ved et uhell (typisk Smart-annonse).'
    elif kurv is not None and kurv >= 10 and (kjop or 0) < 0.5: dom, grunn = 'Fiks kassen', f'{kurv} % legger i kurv, men nesten ingen kjøper. Sjekk frakt, valuta og betaling.'
    elif (kjop or 0) >= 1: dom, grunn = 'Vinner', f'{kjop} % av besøkene kjøper. Lag flere varianter av denne.'
    elif (kjop or 0) >= 0.5: dom, grunn = 'Ok', f'{kjop} % av besøkene kjøper. Greit, men test nye videoer for å komme over 1 %.'
    elif b < 150: dom, grunn = 'Følg med', 'For lite data ennå.'
    else: dom, grunn = 'Svak', f'Bare {kjop} % av besøkene kjøper. Bytt video eller målgruppe.'
    ann.append(dict(k, kurv_pct=kurv, kjop_pct=kjop, kr_per_besok=round(oms / b, 1) if b and oms is not None else None, roas=rs, tiktok_roas=rt, dom=dom, grunn=grunn))
ann.sort(key=lambda r: (-(r.get('brukt') or 0), -(r['omsetning'] or 0)))

# spark-kandidater og ideer
kand = sorted([r for r in rows if r['annonse_kandidat']], key=lambda r: -r['views'])[:6]
best_int = max([v for v in ferdig if v['format'] == 'Intervju på gata'], key=lambda v: v['views'])
best_par = max([v for v in ferdig if v['format'] == 'Par / matching'] or ferdig, key=lambda v: v['views'])
siste30 = [v for v in ferdig if (I_DAG - dt.date.fromisoformat(v['dato'])).days <= 30]
best30 = [v for v in sorted(siste30, key=lambda v: -v['views']) if v['id'] != best_par['id']][:3]
ideer = [
    {'nr': 1, 'hvem': 'Noah', 'tittel': 'Gate-intervju med et «krangel»-spørsmål', 'basert_pa': best_int['id'], 'basert_tekst': best_int['tekst'][:80], 'basert_views': best_int['views'],
     'forste_sekund': 'Start midt i et sterkt svar. Stor gul tekst: «BOOTCUT ELLER SKINNY PÅ KJÆRESTEN DIN?»',
     'vri': 'Spør jenter om guttene de er med. Gutten står ved siden av og reagerer.', 'lengde': '20–30 sek',
     'hvorfor': 'Intervju er det formatet deres som gjør det best over tid, og et spørsmål folk er uenige i gir kommentarer.'},
    {'nr': 2, 'hvem': 'Noah', 'tittel': 'Hun styler ham på 8 sekunder', 'basert_pa': best_par['id'], 'basert_tekst': best_par['tekst'][:80], 'basert_views': best_par['views'],
     'forste_sekund': 'Speil-selfie, to personer, lyst rom. Tekst: «hun valgte fit’en min»',
     'vri': 'Samme som deres beste par-video, men nå er det en historie: før → hun plukker CNB → etter.', 'lengde': '8–12 sek',
     'hvorfor': 'Par-videoene har sterkest start (over 80 % etter 1 sek). En liten historie gjør at folk ser til slutt.'},
    {'nr': 3, 'hvem': 'Noah', 'tittel': '4 kompiser i CNB går mot kamera', 'basert_pa': best30[0]['id'] if best30 else '', 'basert_tekst': best30[0]['tekst'][:80] if best30 else '', 'basert_views': best30[0]['views'] if best30 else None,
     'forste_sekund': 'Dagslys. Alle fire i bildet fra første bilde. Morsom norsk tekst i meme-stil (ikke pen engelsk).',
     'vri': 'Ta det som funket (flere folk, noe skjer) og fjern det som floppet (én gutt alene, mørkt).', 'lengde': '7–10 sek',
     'hvorfor': 'Forsidene viser at 2+ personer og lyst bilde nesten alltid slår én person alene i mørket.'},
]
if kand:
    ideer.append({'nr': 4, 'hvem': 'Cesar', 'tittel': 'Gjør en organisk vinner om til annonse (Spark Ad)', 'basert_pa': kand[0]['id'], 'basert_tekst': kand[0]['tekst'][:80], 'basert_views': kand[0]['views'],
                  'forste_sekund': 'Bruk videoen akkurat som den er. Den har allerede bevist at starten holder.',
                  'vri': 'Lag 2 kopier: én med «Bootcut eller skinny?» som tekst, én med pris. Samme video, bare ny tekst. Test 3 dager.', 'lengde': 'Som originalen',
                  'hvorfor': 'Videoer som holder 60 %+ etter 2 sek organisk, holder også i annonser. Det er billigere enn å lage nye.'})
ideer.append({'nr': 5, 'hvem': 'Cesar', 'tittel': 'Skru ned TikTok-annonsene til én vinner er funnet', 'basert_pa': '', 'basert_tekst': '', 'basert_views': None,
              'forste_sekund': '', 'vri': 'Behold bare Hoodie Test 3 på lavt budsjett (200–300 kr/dag). Test nye Spark Ads med 100 kr/dag hver i 3 dager, og behold bare den som når ROAS 3,2 i Shopify.', 'lengde': '',
              'hvorfor': 'Etter mva, innkjøp, toll, frakt og gebyr er ca. 31 % av salget igjen. Da må hver annonsekrone gi 3,2 kr i salg. Ingen TikTok-kampanje gjør det i Shopify i dag.'})

# annonse-total for brief
_tt = [r for r in ann if r['plattform'] == 'TikTok']
TT_TOTAL = None
def _kr(x): return f'{round(x):,}'.replace(',', ' ')
def _dec(x): return str(round(x, 2)).replace('.', ',')
_b = sum(r.get('brukt') or 0 for r in _tt)
if _b >= 1:
    _o = sum(r['omsetning'] or 0 for r in _tt)
    _v = sum((r.get('brukt') or 0) * (r.get('tiktok_roas') or 0) for r in _tt)
    TT_TOTAL = f'Brukt {_kr(_b)} kr. Shopify sporer {_kr(_o)} kr i salg fra TikTok-annonsene (ROAS {_dec(_o / _b)}). TikTok selv sier ROAS {_dec(_v / _b)}, men teller også folk som bare så annonsen. Grensen for å tjene penger på TikTok er ca. 3,2.'
# dagens brief
sist = sorted(ferdig, key=lambda v: v['dato'])[-14:]
sist_h2 = round(med([v['h2'] for v in sist]))
jul_h2 = round(med([v['h2'] for v in ferdig if v['dato'] < '2026-08-15']))
siste_uke = ukerows[-1] if ukerows else None
brief = [
    {'hvem': 'Noah', 'overskrift': 'Fiks starten før alt annet', 'tekst': f'De siste 14 videoene holder bare {sist_h2} % etter 2 sek. I sommer var det {jul_h2} %. Det er hele forskjellen på 3 000 og 100 000 views.'},
    {'hvem': 'Noah', 'overskrift': 'Film i dag', 'tekst': 'Ett gate-intervju (idé 1) og én med 2+ personer i dagslys (idé 2 eller 3). Ikke flere enn 2 i dag.'},
    {'hvem': 'Noah', 'overskrift': 'Slutt med', 'tekst': 'Én gutt alene i mørket med liten engelsk tekst og «15 % off in bio». Det har floppet nesten hver gang i november.'},
    {'hvem': 'Cesar', 'overskrift': 'Bruk vinnerne som annonser', 'tekst': (f'«{kand[0]["tekst"][:38].rstrip()}…» holdt {kand[0]["hold_2s"]} % etter 2 sek og fikk {kand[0]["views"]:,} views. Kjør den som Spark Ad.'.replace(',', ' ')) if kand else 'Ingen ferske vinnere ennå.'},
    *([{'hvem': 'Cesar', 'overskrift': 'TikTok-annonser totalt', 'tekst': TT_TOTAL}] if TT_TOTAL else []),
    {'hvem': 'Cesar', 'overskrift': 'Stopp tapere', 'tekst': 'Grensen er 3,2 kr salg per annonsekrone på TikTok og 4,9 på Meta (Meta-partneren tar 10 %). Stopp alt som ligger under etter 3 dager. Se Annonser-fanen.'},
    {'hvem': 'Lært', 'overskrift': 'Ukens lærdom', 'tekst': 'Samme jeans kan gi 2 000 eller 200 000 views. Det er nesten aldri produktet. Det er første sekund: flere folk, lyst, noe som skjer.'},
]

meta = [{'label': 'bygg_lab.py', 'value': open(__file__, encoding='utf-8').read(), 'type': 'code', 'lang': 'python'},
        {'label': 'Kilder', 'value': 'TikTok Studio (seertid per sekund, trafikk-kilder, delinger, lagringer per video), CNB-poster (tekst, dato), Shopify (besøk og salg per annonsekampanje)'},
        {'label': 'Laget', 'value': dt.datetime.now().strftime('%Y-%m-%d %H:%M')}]
for navn, data in [('videoer', rows), ('kurver', kurver), ('regler', regler), ('uker', ukerows), ('annonser', ann), ('ideer', ideer), ('brief', brief), ('ordre', ordre_rows)]:
    json.dump({'rows': data, 'meta': meta}, open(os.path.join(D, navn + '.json'), 'w'), ensure_ascii=False)
print(len(rows), 'videoer', len(regler), 'regler', len(ukerows), 'uker', len(ann), 'kampanjer')
