// Supabase Edge Function «lager» for CNB Labs (Lager-fanen).
// Leser en faktura fra fabrikken, legger den under «Kommer inn» og setter ny leveringstid
// i størrelsesnavnene i Shopify (f.eks. «30x32 (forhåndsbestilling 2–3 uker)»).
// Lim inn i Supabase → Edge Functions → «lager». Skru AV «Verify JWT» (appen bruker sin egen kode, x-cnb).
// Shopify-appen trenger read/write_products, read/write_translations, read_locales og read/write_metaobjects
// (jeans-størrelsene er koblet til Shopify sine standardstørrelser, så teksten ligger i et metaobjekt).
// Secrets: CNB_APP_HASH og ANTHROPIC_API_KEY (finnes fra før), SHOPIFY_SHOP (kbxw06-i1.myshopify.com)
// og enten SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (app fra Shopify Dev Dashboard) eller SHOPIFY_TOKEN.
// Data lagres i tabellen annonse_kv (nøkkel «lager_forsendelser»), samme tabell som annonser-funksjonen bruker.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-cnb",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });
const KV = "lager_forsendelser";

// Varene vi kjenner. Nøkkelen er det samme navnet som brukes i lager.json.
const JEANS = ["28x30", "30x32", "31x32", "32x32", "32x34"];
const HOODIE = ["XS", "S", "M", "L"];
const KJENTE = [...JEANS.map((s) => "Jeans " + s), ...HOODIE.map((s) => "Hoodie " + s)];
const PRODUKT: Record<string, string> = { Jeans: "slim-bootcut", Hoodie: "hettegenser" }; // Shopify-handle
const VALG = ["1–2 uker", "2–3 uker", "3–4 uker", "4–6 uker"];

async function sha(s: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hent(): Promise<any[]> {
  const { data } = await db.from("annonse_kv").select("value").eq("key", KV).maybeSingle();
  try { return JSON.parse(data?.value || "[]"); } catch { return []; }
}
async function lagre(L: any[]) {
  const { error } = await db.from("annonse_kv").upsert({ key: KV, value: JSON.stringify(L), updated_at: new Date().toISOString() });
  if (error) throw new Error("Fikk ikke lagret: " + error.message);
}
const iDag = () => new Date(Date.now() + 3600e3).toISOString().slice(0, 10); // norsk dato (vintertid)

// ---------- 1) Les fakturaen med Claude ----------
const PROMPT = `Dette er en faktura (eller ordrebekreftelse) fra fabrikken til klesmerket CNB. Finn hvor mange av hver vare og størrelse som er bestilt.

Varene vi har:
- Jeans i størrelse 28x30, 30x32, 31x32, 32x32, 32x34 (midje x lengde).
- Hoodie (navy/marineblå/blå hettegenser) i XS, S, M, L.

Regler:
- Står det bare midjemål på jeans: 28 = 28x30, 30 = 30x32, 31 = 31x32, 32 = 32x34.
- Navy, marine, blå eller dark blue hoodie/hettegenser = Hoodie.
- Alt annet (andre farger, andre varer, frakt, prøver) skal IKKE inn i «rader», men listes i «annet».
- Legg sammen hvis samme vare og størrelse står flere ganger.
- Ikke gjett. Er du usikker på en linje, legg den i «annet» med en kort forklaring.

Svar KUN med JSON, uten annen tekst:
{"fakturanr": "..." eller null, "fakturadato": "YYYY-MM-DD" eller null, "leverandor": "..." eller null,
 "rader": [{"key": "Jeans 30x32", "antall": 40}],
 "annet": ["kort beskrivelse av linjer som ikke passet"]}
Gyldige verdier for key: ${KJENTE.join(", ")}.`;

async function lesFaktura(fil: { type: string; data: string }) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("ANTHROPIC_API_KEY mangler i Supabase");
  const doc = fil.type === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: fil.data } }
    : { type: "image", source: { type: "base64", media_type: fil.type, data: fil.data } };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 4000, messages: [{ role: "user", content: [doc, { type: "text", text: PROMPT }] }] }),
  }).then((x) => x.json());
  if (r.error) throw new Error("Claude: " + (r.error.message || r.error.type));
  const txt = (r.content || []).map((c: any) => c.text || "").join("");
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("Klarte ikke å lese fakturaen");
  const j = JSON.parse(m[0]);
  const sum: Record<string, number> = {};
  const annet: string[] = Array.isArray(j.annet) ? j.annet.map(String) : [];
  for (const x of j.rader || []) {
    const k = String(x.key || "").trim(), n = Math.round(Number(x.antall));
    if (!KJENTE.includes(k)) { annet.push(`${k}: ${x.antall}`); continue; }
    if (n > 0) sum[k] = (sum[k] || 0) + n;
  }
  const rader = KJENTE.filter((k) => sum[k]).map((k) => ({ key: k, antall: sum[k] }));
  return { fakturanr: j.fakturanr || null, fakturadato: j.fakturadato || null, leverandor: j.leverandor || null, rader, annet };
}

// ---------- 2) Shopify ----------
let tokenCache: { t: string; ut: number } | null = null;
async function shopToken() {
  const fast = Deno.env.get("SHOPIFY_TOKEN");
  if (fast) return fast;
  if (tokenCache && tokenCache.ut > Date.now()) return tokenCache.t;
  const shop = Deno.env.get("SHOPIFY_SHOP"), id = Deno.env.get("SHOPIFY_CLIENT_ID"), sec = Deno.env.get("SHOPIFY_CLIENT_SECRET");
  if (!shop || !id || !sec) return null;
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: id.trim(), client_secret: sec.trim() }),
  });
  const txt = await r.text();
  let j: any = {}; try { j = JSON.parse(txt); } catch { /* ikke JSON */ }
  if (!j.access_token) throw new Error("Shopify ga ikke nøkkel (" + r.status + "): " + (j.error_description || j.error || txt.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toString().slice(0, 400));
  tokenCache = { t: j.access_token, ut: Date.now() + Math.max(60, (Number(j.expires_in) || 3600) - 300) * 1000 };
  return j.access_token as string;
}
async function gql(query: string, variables: Record<string, unknown> = {}) {
  const t = await shopToken();
  if (!t) throw new Error("Shopify er ikke koblet til ennå");
  const r = await fetch(`https://${Deno.env.get("SHOPIFY_SHOP")}/admin/api/2025-10/graphql.json`, {
    method: "POST", headers: { "content-type": "application/json", "X-Shopify-Access-Token": t },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error("Shopify: " + JSON.stringify(j.errors).slice(0, 300));
  return j.data;
}
// «30x32 (forhåndsbestilling 1–2 uker)» -> størrelse «30x32», tekst i parentes, og selve tidsrommet «1–2»
const ROM = /(\d+)\s*[–-]\s*(\d+)/;
const strAv = (navn: string) => navn.replace(/\s*\(.*\)\s*$/, "").trim();
const nyttRom = (tekst: string, tid: string) => tekst.replace(ROM, tid.replace(/\s*uker$/, ""));

async function hentProdukt(handle: string) {
  const d = await gql(`query($q:String!){ products(first:1, query:$q){ nodes{ id handle options{ id name optionValues{ id name linkedMetafieldValue } } } } }`, { q: "handle:" + handle });
  return (d.products?.nodes || []).find((x: any) => x.handle === handle) || null;
}
// Tekst og oversettelser for ett felt: størrelsesverdi («name») eller, når størrelsen er koblet til Shopify sine
// standardstørrelser, metaobjektet bak den («label»). res = ID-en som teksten faktisk ligger på.
async function oversettelser(res: string, felt: string) {
  const d = await gql(`query($id:ID!){ shopLocales{ locale primary }
    translatableResource(resourceId:$id){ translatableContent{ key digest } } }`, { id: res });
  const locales = (d.shopLocales || []).filter((l: any) => !l.primary).map((l: any) => l.locale);
  const t: Record<string, string> = {};
  for (const loc of locales) {
    const x = await gql(`query($id:ID!,$l:String!){ translatableResource(resourceId:$id){ translations(locale:$l){ key value } } }`, { id: res, l: loc });
    const v = (x.translatableResource?.translations || []).find((y: any) => y.key === felt);
    if (v?.value) t[loc] = v.value;
  }
  const digest = (d.translatableResource?.translatableContent || []).find((c: any) => c.key === felt)?.digest || null;
  return { t, digest };
}

// Setter ny tekst på størrelsene. nye: {"Jeans 30x32": "2–3 uker"}. Returnerer hva som ble endret (med gammel tekst, for angre).
// fast (ved angre): {[verdi-id]: gammel tekst, ["forv:"+id]: teksten vi satte, ["ov:"+id+":"+språk]: gammel oversettelse}
async function settLeveringstid(nye: Record<string, string>, fast?: Record<string, string>) {
  const endret: any[] = [], hoppet: any[] = [];
  for (const [prod, handle] of Object.entries(PRODUKT)) {
    const keys = Object.keys(nye).filter((k) => k.startsWith(prod + " "));
    if (!keys.length) continue;
    const p = await hentProdukt(handle);
    if (!p) { keys.forEach((k) => hoppet.push({ key: k, grunn: "Fant ikke produktet i Shopify" })); continue; }
    const opt = p.options.find((o: any) => /størrelse|size/i.test(o.name)) || p.options[0];
    const meta: any[] = [];
    for (const k of keys) {
      const str = k.slice(prod.length + 1);
      const v = opt.optionValues.find((x: any) => strAv(x.name) === str);
      if (!v) { hoppet.push({ key: k, grunn: "Fant ikke størrelsen i Shopify" }); continue; }
      let ny: string;
      if (fast && fast["forv:" + v.id] && fast["forv:" + v.id] !== v.name) { hoppet.push({ key: k, grunn: `Står nå «${v.name}» (endret siden), så den er ikke rørt` }); continue; }
      if (fast && fast[v.id]) ny = fast[v.id];
      else if (ROM.test(v.name)) ny = nyttRom(v.name, nye[k]);
      else { hoppet.push({ key: k, grunn: `«${v.name}» har ingen leveringstid i navnet, så den er ikke endret` }); continue; }
      if (ny === v.name) { hoppet.push({ key: k, grunn: `Står allerede «${v.name}»` }); continue; }
      const mo = v.linkedMetafieldValue || null;
      meta.push({ key: k, id: v.id, fra: v.name, til: ny, res: mo || v.id, felt: mo ? "label" : "name", mo });
    }
    if (!meta.length) continue;
    // Les oversettelser FØR teksten endres, så vi vet hva som sto der.
    for (const m of meta) m.ov = (await oversettelser(m.res, m.felt)).t;
    const ok: any[] = [];
    // a) Størrelser koblet til Shopify sine standardstørrelser: teksten ligger i metaobjektet.
    for (const m of meta.filter((x) => x.mo)) {
      const d = await gql(`mutation($id:ID!,$m:MetaobjectUpdateInput!){ metaobjectUpdate(id:$id, metaobject:$m){ userErrors{ message } } }`,
        { id: m.mo, m: { fields: [{ key: "label", value: m.til }] } });
      const fe = d.metaobjectUpdate?.userErrors || [];
      if (fe.length) hoppet.push({ key: m.key, grunn: "Shopify: " + fe.map((e: any) => e.message).join(", ") }); else ok.push(m);
    }
    // b) Vanlige størrelser: teksten ligger på produktet.
    const vanlige = meta.filter((x) => !x.mo);
    if (vanlige.length) {
      const d = await gql(`mutation($p:ID!,$o:OptionUpdateInput!,$v:[OptionValueUpdateInput!]){
        productOptionUpdate(productId:$p, option:$o, optionValuesToUpdate:$v, variantStrategy:LEAVE_AS_IS){ userErrors{ field message } } }`,
        { p: p.id, o: { id: opt.id }, v: vanlige.map((m) => ({ id: m.id, name: m.til })) });
      const fe = d.productOptionUpdate?.userErrors || [];
      if (fe.length) vanlige.forEach((m) => hoppet.push({ key: m.key, grunn: "Shopify: " + fe.map((e: any) => e.message).join(", ") }));
      else ok.push(...vanlige);
    }
    // Oversettelser (f.eks. engelsk «pre-order, ships in 1–2 weeks»): bytt tidsrommet der også.
    for (const m of ok) {
      m.ovFeil = [];
      const sprak = Object.keys(m.ov).filter((l) => (fast && fast["ov:" + m.id + ":" + l]) || ROM.test(m.ov[l]));
      if (!sprak.length) { endret.push(m); continue; }
      const { digest } = await oversettelser(m.res, m.felt);
      const tr = sprak.map((l) => ({ locale: l, key: m.felt, value: fast && fast["ov:" + m.id + ":" + l] ? fast["ov:" + m.id + ":" + l] : nyttRom(m.ov[l], nye[m.key]), translatableContentDigest: digest }));
      if (!digest) { m.ovFeil = sprak; endret.push(m); continue; }
      const r = await gql(`mutation($id:ID!,$t:[TranslationInput!]!){ translationsRegister(resourceId:$id, translations:$t){ userErrors{ message } } }`, { id: m.res, t: tr });
      if ((r.translationsRegister?.userErrors || []).length) m.ovFeil = sprak;
      m.ovNy = Object.fromEntries(tr.map((x) => [x.locale, x.value]));
      endret.push(m);
    }
  }
  return { endret, hoppet };
}

// ---------- 3) Selve funksjonen ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const tok = req.headers.get("x-cnb") || "";
  if (!tok || (await sha(tok)) !== Deno.env.get("CNB_APP_HASH")) return json({ feil: "Ikke tilgang" }, 401);
  try {
    const b = await req.json();
    const hva = b.hva || "liste";

    if (hva === "liste") return json({ forsendelser: await hent(), shopify: !!(Deno.env.get("SHOPIFY_TOKEN") || Deno.env.get("SHOPIFY_CLIENT_ID")) });

    if (hva === "faktura") {
      const tid = String(b.leveringstid || "");
      if (!VALG.includes(tid)) return json({ feil: "Velg leveringstid" }, 400);
      if (!b.fil?.data || !/^(image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(b.fil.type)) return json({ feil: "Last opp et bilde eller en PDF" }, 400);
      const f = await lesFaktura(b.fil);
      if (!f.rader.length) return json({ feil: "Fant ingen jeans eller hoodies i fakturaen.", annet: f.annet }, 422);
      const L = await hent();
      if (f.fakturanr && !b.likevel && L.some((x) => x.fakturanr === f.fakturanr && x.status !== "angret"))
        return json({ feil: `Faktura ${f.fakturanr} er allerede lagt inn.`, duplikat: true }, 409);
      // Leveringstid i Shopify. Feiler Shopify, lagres bestillingen likevel, og svaret sier fra.
      let sh: any = { endret: [], hoppet: [] }, shFeil: string | null = null;
      try { sh = await settLeveringstid(Object.fromEntries(f.rader.map((r) => [r.key, tid]))); }
      catch (e) { shFeil = String((e as Error).message || e); }
      const ny = {
        id: crypto.randomUUID(), status: "vei", dato: iDag(), registrert: new Date().toISOString(),
        leveringstid: tid, fakturanr: f.fakturanr, fakturadato: f.fakturadato, leverandor: f.leverandor, filnavn: String(b.fil.navn || ""),
        rader: f.rader, annet: f.annet,
        shopify: { endret: sh.endret.map((m: any) => ({ key: m.key, id: m.id, fra: m.fra, til: m.til, ov: m.ov, ovNy: m.ovNy || {}, ovFeil: m.ovFeil })), hoppet: sh.hoppet, feil: shFeil },
      };
      L.push(ny); await lagre(L);
      return json({ ok: true, forsendelse: ny });
    }

    if (hva === "angre") {
      const L = await hent();
      const f = L.find((x) => x.id === b.id);
      if (!f) return json({ feil: "Fant ikke bestillingen" }, 404);
      // Sett navnene tilbake, men bare der Shopify fortsatt viser det vi satte (ellers har noen endret det siden).
      const tilbake: Record<string, string> = {}, keys: Record<string, string> = {};
      for (const m of f.shopify?.endret || []) {
        tilbake[m.id] = m.fra; tilbake["forv:" + m.id] = m.til; keys[m.key] = "";
        for (const [l, v] of Object.entries(m.ov || {})) tilbake["ov:" + m.id + ":" + l] = String(v);
      }
      let sh: any = { endret: [], hoppet: [] };
      if (Object.keys(keys).length) sh = await settLeveringstid(keys, tilbake);
      f.status = "angret"; f.angret = new Date().toISOString();
      await lagre(L);
      return json({ ok: true, tilbake: sh.endret.map((m: any) => ({ key: m.key, til: m.til })), hoppet: sh.hoppet });
    }

    if (hva === "mottatt") {
      const L = await hent();
      const f = L.find((x) => x.id === b.id);
      if (!f) return json({ feil: "Fant ikke bestillingen" }, 404);
      f.status = "mottatt"; f.mottatt = iDag();
      await lagre(L);
      return json({ ok: true });
    }
    return json({ feil: "Ukjent handling" }, 400);
  } catch (e) {
    return json({ feil: String((e as Error).message || e) }, 500);
  }
});
