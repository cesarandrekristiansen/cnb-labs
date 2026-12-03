// Supabase Edge Function «annonser» for CNB Annonser.
// Holder TikTok-nøkkelen på serveren. Appen sender bare et avledet passord-token.
// Secrets i Supabase: TIKTOK_APP_ID, TIKTOK_SECRET, CNB_APP_HASH, CRON_KEY, ANTHROPIC_API_KEY (+ SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY finnes fra før).
import { createClient } from "npm:@supabase/supabase-js@2";

const ADV = "7700645277937778689";
const API = "https://business-api.tiktok.com/open_api/v1.3";
const APP = "https://cesarnoirblix.com/annonser";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-cnb",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "content-type": "application/json" } });

async function sha(s: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function getKv(k: string) {
  const { data } = await db.from("annonse_kv").select("value").eq("key", k).maybeSingle();
  return data?.value ?? null;
}
async function setKv(k: string, v: string) {
  await db.from("annonse_kv").upsert({ key: k, value: v, updated_at: new Date().toISOString() });
}
async function logg(hva: string, detaljer: unknown) {
  await db.from("annonse_logg").insert({ hva, detaljer });
}
async function tt(path: string, params: Record<string, unknown> | null, body?: unknown) {
  const token = await getKv("tiktok_token");
  if (!token) throw new Error("TikTok er ikke koblet til");
  let url = API + path;
  if (params) url += "?" + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const r = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { "Access-Token": token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error(`TikTok: ${j.message} (${j.code})`);
  return j.data;
}
// Fortjeneste etter varer, toll, frakt, gebyr, mva og returer (fra «CNB fortjeneste per vare», 30. nov 2026).
// Andel av salget (inkl. mva) dere sitter igjen med før annonser: hettegenser 269,5/894, jeans 316,5/1178.
// Fortjeneste per krone salg. Fra 30. nov 2026: alle får 10 % rabatt på alt (automatisk i kassen), så tallene regnes etter 10 % rabatt
// til Cesar sier noe annet. Null-grense ROAS: hettegenser 3,1 · jeans 3,6 · blandet 3,35.
const MARGIN: Record<string, number> = { hettegenser: 1 / 3.1, jeans: 1 / 3.6, blandet: 1 / 3.35 };
const produkt = (navn: string) => /hoodie|hette/i.test(navn) ? "hettegenser" : /bootcut|jeans|denim/i.test(navn) ? "jeans" : "blandet";
const dag = (d: number) => new Date(Date.now() + 3600e3 - d * 864e5).toISOString().slice(0, 10);

async function spGet(path: string) {
  const out: any[] = [];
  for (let page = 1; page <= 5; page++) {
    const d = await tt(path, { advertiser_id: ADV, page_size: 100, page });
    out.push(...(d.list || []));
    if (!d.page_info || page >= d.page_info.total_page) break;
  }
  return out;
}

async function kampanjer(dager: number) {
  const [rep, kamp, grp] = await Promise.all([
    tt("/report/integrated/get/", {
      advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_CAMPAIGN", dimensions: ["campaign_id"],
      metrics: ["campaign_name", "spend", "complete_payment", "complete_payment_roas", "cpm", "impressions", "clicks", "ctr"],
      start_date: dag(dager - 1), end_date: dag(0), page_size: 200,
    }),
    spGet("/smart_plus/campaign/get/"),
    spGet("/smart_plus/adgroup/get/"),
  ]);
  const info: Record<string, any> = {};
  for (const c of kamp) info[c.campaign_id] = c;
  const gb: Record<string, number> = {};
  for (const g of grp) if (g.operation_status === "ENABLE" && g.budget_mode !== "BUDGET_MODE_INFINITE") gb[g.campaign_id] = (gb[g.campaign_id] || 0) + Number(g.budget || 0);
  const rows = (rep.list || []).map((x: any) => {
    const i = info[x.dimensions.campaign_id] || {};
    const m = x.metrics;
    const kb = i.budget_mode && i.budget_mode !== "BUDGET_MODE_INFINITE" ? Number(i.budget) : null;
    return {
      id: x.dimensions.campaign_id, plattform: "TikTok", navn: m.campaign_name,
      status: i.operation_status === "ENABLE" ? "Active" : "Paused",
      budsjett: kb || gb[x.dimensions.campaign_id] || null,
      brukt: Number(m.spend), kjop: Number(m.complete_payment), roas: Number(m.complete_payment_roas),
      cpm: Number(m.cpm), visninger: Number(m.impressions), klikk: Number(m.clicks), ctr: m.ctr + "%",
      laget: i.create_time || null,
    };
  }).map((r: any) => {
    const pr = produkt(r.navn), mg = MARGIN[pr];
    return { ...r, produkt: pr, be: Math.round((1 / mg) * 100) / 100, fortjeneste: Math.round(r.brukt * (r.roas || 0) * mg - r.brukt) };
  }).filter((r: any) => r.brukt > 0 || r.status === "Active");
  return { fra: dag(dager - 1), til: dag(0), hentet: new Date().toISOString(), kampanjer: rows };
}
// ---- Meta (Marketing API). Nøkkel: Supabase-secret META_TOKEN (systembruker «CNB Annonser» i bedriften CNB). ----
// Meta lærer for seg selv: egen null-grense (4,9, fordi Meta-partneren tar 10 % av fullpris), egne vinnere og tapere.
// Appen lager Meta-annonser bare når du godkjenner en plan, og autopiloten skrur bare av Meta-tester appen selv har laget.
const META_API = "https://graph.facebook.com/v21.0";
const META_KONTO = "act_2853983974974019"; // annonsekonto «CNB» i bedriften CNB (1783133149568062)
const META_BE = 4.9;
async function meta(path: string, params: Record<string, string> = {}, post?: Record<string, string>) {
  const token = Deno.env.get("META_TOKEN");
  if (!token) throw new Error("Meta er ikke koblet til (mangler META_TOKEN i Supabase)");
  const u = new URL(META_API + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { method: post ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, ...(post ? { "content-type": "application/x-www-form-urlencoded" } : {}) }, body: post ? new URLSearchParams(post) : undefined });
  const j = await r.json();
  if (j.error) throw new Error(`Meta: ${j.error.error_user_title ? j.error.error_user_title + ": " : ""}${j.error.error_user_msg || j.error.message}${j.error.error_subcode ? " (" + j.error.error_subcode + ")" : ""}`);
  return j;
}
const metaKjop = (arr: any[] | undefined) => { const a = (arr || []).find((x: any) => /^(purchase|offsite_conversion\.fb_pixel_purchase|omni_purchase)$/.test(x.action_type)); return a ? Number(a.value) : 0; };
async function metaKampanjer(dager: number) {
  const [ins, kamp] = await Promise.all([
    meta(`/${META_KONTO}/insights`, { level: "campaign", fields: "campaign_id,campaign_name,spend,actions,action_values,impressions,clicks,cpm,ctr", time_range: JSON.stringify({ since: dag(dager - 1), until: dag(0) }), limit: "200" }),
    meta(`/${META_KONTO}/campaigns`, { fields: "id,name,status,effective_status,daily_budget,created_time", limit: "200" }),
  ]);
  const info: Record<string, any> = {}; for (const c of kamp.data || []) info[c.id] = c;
  const sett = new Set<string>();
  const rows = (ins.data || []).map((x: any) => {
    const c = info[x.campaign_id] || {}; sett.add(x.campaign_id);
    const brukt = Number(x.spend || 0), kjop = metaKjop(x.actions), verdi = metaKjop(x.action_values);
    const roas = brukt ? Math.round((verdi / brukt) * 100) / 100 : 0;
    return { id: x.campaign_id, plattform: "Meta", navn: x.campaign_name, status: c.effective_status === "ACTIVE" ? "Active" : "Paused", budsjett: c.daily_budget ? Number(c.daily_budget) / 100 : null, brukt, kjop, roas, cpm: Number(x.cpm || 0), visninger: Number(x.impressions || 0), klikk: Number(x.clicks || 0), ctr: (Number(x.ctr || 0)).toFixed(2) + "%", laget: c.created_time || null, produkt: produkt(x.campaign_name), be: META_BE, fortjeneste: Math.round(verdi / META_BE - brukt) };
  });
  for (const c of kamp.data || []) if (!sett.has(c.id) && c.effective_status === "ACTIVE") rows.push({ id: c.id, plattform: "Meta", navn: c.name, status: "Active", budsjett: c.daily_budget ? Number(c.daily_budget) / 100 : null, brukt: 0, kjop: 0, roas: 0, laget: c.created_time, produkt: produkt(c.name), be: META_BE, fortjeneste: 0 });
  return rows;
}

// ---- Meta: lage annonser (samme flyt som TikTok: last opp video → plan → du godkjenner → går live) ----
// Oppsettet (piksel, Facebook-side, Instagram-konto, lenke) kopieres fra Meta-annonsene som finnes, så nye annonser ligner det som virker.
async function metaMal() {
  const ads = await meta(`/${META_KONTO}/ads`, { fields: "name,effective_status,adset{promoted_object},creative{object_story_spec,instagram_user_id,actor_id}", limit: "100" });
  const liste = ads.data || [];
  const harPiksel = (x: any) => !!x.adset?.promoted_object?.pixel_id;
  const a = liste.find((x: any) => x.effective_status === "ACTIVE" && harPiksel(x)) || liste.find(harPiksel) || liste[0];
  const oss = a?.creative?.object_story_spec || {};
  let pixel_id = a?.adset?.promoted_object?.pixel_id || null;
  if (!pixel_id) pixel_id = (await meta(`/${META_KONTO}/adspixels`, { fields: "id,name" })).data?.[0]?.id || null;
  const page_id = oss.page_id || a?.creative?.actor_id || null;
  const instagram_user_id = oss.instagram_user_id || a?.creative?.instagram_user_id || null;
  const lenke = oss.video_data?.call_to_action?.value?.link || oss.link_data?.link || "https://cesarnoirblix.com/";
  if (!page_id || !pixel_id) throw new Error("Fant ikke Facebook-side eller piksel i Meta-annonsene som finnes.");
  return { page_id, instagram_user_id, pixel_id, lenke, fra: a?.name || "" };
}
// Grupper (målgrupper) vi kan teste på Meta. Egne resultater, egen null-grense (4,9). Ingenting hentes fra TikTok.
const META_POOL: any[] = [
  { navn: "Norge · menn 18–24", land: "NO", alder: [18, 24], kjonn: [1], auto: false, hvorfor: "Hovedmålgruppen.", fast: true },
  { navn: "Norge · menn 25–34", land: "NO", alder: [25, 34], kjonn: [1], auto: false, hvorfor: "Eldre kjøpere har ofte mer penger.", fast: true },
  { navn: "Norge · Meta velger", land: "NO", alder: [18, 65], kjonn: null, auto: true, hvorfor: "Meta finner selv folk som kjøper (Advantage+ målgruppe).", fast: true },
  { navn: "Norge · kvinner 18–34 (gave)", land: "NO", alder: [18, 34], kjonn: [2], auto: false, hvorfor: "Kjøper de til kjæresten?", fast: true },
  { navn: "Sverige · Meta velger", land: "SE", alder: [18, 65], kjonn: null, auto: true, hvorfor: "Naboland, lik smak.", fast: true },
  { navn: "Danmark · Meta velger", land: "DK", alder: [18, 65], kjonn: null, auto: true, hvorfor: "Naboland, lik smak.", fast: true },
  { navn: "Norge · menn 18–34", land: "NO", alder: [18, 34], kjonn: [1], auto: false, hvorfor: "Nytt: bred gruppe med mer rom for Meta å finne kjøpere." },
];
const metaTargeting = (c: any) => {
  const t: any = { geo_locations: { countries: [c.land] }, age_min: c.alder[0], age_max: c.alder[1], targeting_automation: { advantage_audience: c.auto ? 1 : 0 } };
  if (c.kjonn) t.genders = c.kjonn;
  return t;
};
// Meta-tester laget av appen, per gruppe-navn (uten dato), hele levetiden.
async function metaTestResultater() {
  const kid = await getKv("meta_test_kampanje");
  const R: Record<string, any> = {};
  if (!kid) return { kid: null, R };
  const [ins, sets] = await Promise.all([
    meta(`/${kid}/insights`, { level: "adset", fields: "adset_id,adset_name,spend,actions,action_values", date_preset: "maximum", limit: "200" }).catch(() => ({ data: [] })),
    meta(`/${kid}/adsets`, { fields: "id,name,effective_status,daily_budget", limit: "200" }).catch(() => ({ data: [] })),
  ]);
  const st: Record<string, any> = {}; for (const s of sets.data || []) st[s.id] = s;
  for (const x of ins.data || []) {
    const navn = String(x.adset_name || "").split(" · ").slice(1).join(" · "); if (!navn) continue;
    const o = R[navn] ||= { brukt: 0, verdi: 0, kjop: 0, pa: [] as any[] };
    o.brukt += Number(x.spend || 0); o.verdi += metaKjop(x.action_values); o.kjop += metaKjop(x.actions);
    const s = st[x.adset_id]; if (s && s.effective_status === "ACTIVE") o.pa.push({ id: x.adset_id, budsjett: Number(s.daily_budget || 0) / 100 });
  }
  return { kid, R, sets: sets.data || [] };
}
const metaDom = (r: any) => {
  if (!r || r.brukt < 300) return { status: "ny", tekst: r ? `Lite data ennå (${Math.round(r.brukt)} kr brukt).` : "Ikke testet på Meta før." };
  const roas = r.verdi / r.brukt, fort = Math.round(r.verdi / META_BE - r.brukt);
  const t = `Før på Meta: ${Math.round(r.brukt)} kr brukt, ${r.kjop} kjøp, ROAS ${roas.toFixed(1)}, fortjeneste ${fort} kr.`;
  if ((r.brukt >= 1000 && !r.kjop) || (r.brukt >= 1500 && roas < 0.5 * META_BE) || (r.brukt >= 2500 && roas < META_BE)) return { status: "taper", tekst: t };
  if (roas >= META_BE && r.kjop >= 2) return { status: "vinner", tekst: t };
  return { status: "usikker", tekst: t };
};
// ---- Hva vi vet om Meta: hele Meta-historikken (Meta lagrer den selv), bare Meta-tall, egen null-grense 4,9. ----
// Regnes ut på nytt hver natt av autopiloten (og når du åpner «Hva jeg vet»), lagres i annonse_kv «meta_kunnskap».
const META_ALDER: Record<string, [number, number]> = { "18-24": [18, 24], "25-34": [25, 34], "35-44": [35, 44], "45-54": [45, 54], "55-64": [55, 64], "65+": [65, 65] };
async function metaKunnskap(tving = false) {
  const lagret = JSON.parse((await getKv("meta_kunnskap")) || "null");
  if (!tving && lagret && Date.now() - Date.parse(lagret.laget) < 12 * 3600e3) return lagret;
  const F = "spend,actions,action_values,impressions";
  const hent = async (params: Record<string, string>) => { const ut: any[] = []; let after = ""; for (let i = 0; i < 20; i++) { const d = await meta(`/${META_KONTO}/insights`, { ...params, fields: F + (params.level === "ad" ? ",ad_id,ad_name,adset_name,campaign_name" : ""), date_preset: "maximum", limit: "500", ...(after ? { after } : {}) }); ut.push(...(d.data || [])); after = d.paging?.cursors?.after; if (!d.paging?.next) break; } return ut; };
  const [alder, kjonn, land, plass, ads] = await Promise.all([
    hent({ level: "account", breakdowns: "age" }), hent({ level: "account", breakdowns: "gender" }),
    hent({ level: "account", breakdowns: "country" }), hent({ level: "account", breakdowns: "publisher_platform" }),
    hent({ level: "ad" }),
  ]);
  const funn: any[] = [];
  const legg = (dim: string, verdi: string, x: any) => {
    const brukt = Number(x.spend || 0); if (!brukt) return;
    const verdiKr = metaKjop(x.action_values), kjop = metaKjop(x.actions), fort = verdiKr / META_BE - brukt;
    const f = funn.find((o) => o.dim === dim && o.verdi === verdi) || (funn.push({ dim, verdi, brukt: 0, salg: 0, kjop: 0, fort: 0 }), funn[funn.length - 1]);
    f.brukt += brukt; f.salg += verdiKr; f.kjop += kjop; f.fort += fort;
  };
  const KJ: Record<string, string> = { male: "Menn", female: "Kvinner", unknown: "Ukjent" };
  const LN: Record<string, string> = { NO: "Norge", SE: "Sverige", DK: "Danmark", FI: "Finland", DE: "Tyskland", GB: "Storbritannia", US: "USA" };
  const PL: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", audience_network: "Audience Network", messenger: "Messenger", threads: "Threads" };
  for (const x of alder) legg("Alder", x.age, x);
  for (const x of kjonn) legg("Kjønn", KJ[x.gender] || x.gender, x);
  for (const x of land) legg("Land", LN[x.country] || x.country, x);
  for (const x of plass) legg("Plass", PL[x.publisher_platform] || x.publisher_platform, x);
  for (const x of ads) { legg("Annonse", String(x.ad_name || x.ad_id).slice(0, 80), x); legg("Produkt", produkt(`${x.campaign_name} ${x.adset_name} ${x.ad_name}`), x); }
  const ut = funn.map((o) => ({ dim: o.dim, verdi: o.verdi, brukt: Math.round(o.brukt), kjop: o.kjop, roas: o.brukt ? Math.round((o.salg / o.brukt) * 100) / 100 : 0, fortjeneste: Math.round(o.fort), per100: o.brukt ? Math.round((o.fort / o.brukt) * 100) : 0, sikkerhet: o.brukt >= 3000 && o.kjop >= 10 ? "sikker" : o.brukt >= 1000 ? "middels" : "lite data" }))
    .filter((o) => o.dim !== "Annonse" || o.brukt >= 200)
    .sort((a, b) => a.dim.localeCompare(b.dim) || b.per100 - a.per100);
  const totalt = ads.reduce((a, x) => a + Number(x.spend || 0), 0);
  const fortTot = ads.reduce((a, x) => a + metaKjop(x.action_values) / META_BE - Number(x.spend || 0), 0);
  const snitt = totalt ? Math.round((fortTot / totalt) * 100) : 0; // fortjeneste per 100 kr for hele Meta-kontoen
  const res = { laget: new Date().toISOString(), brukt: Math.round(totalt), be: META_BE, snitt, funn: ut };
  await setKv("meta_kunnskap", JSON.stringify(res));
  return res;
}
// Poeng for en Meta-målgruppe: hvor mye bedre eller verre alder, kjønn og land den treffer har gjort enn snittet på Meta
// (relativt, siden hele Meta-historikken ligger under null-grensen: da skal vi velge de beste, ikke ta ut alt).
function metaPoeng(c: any, kn: any) {
  const F = (kn?.funn || []).filter((f: any) => f.sikkerhet !== "lite data");
  const treff: any[] = [];
  for (const [k, [a, b]] of Object.entries(META_ALDER)) if (!c.auto && a <= c.alder[1] && b >= c.alder[0]) { const f = F.find((x: any) => x.dim === "Alder" && x.verdi === k); if (f) treff.push(f); }
  if (c.kjonn) { const f = F.find((x: any) => x.dim === "Kjønn" && x.verdi === (c.kjonn[0] === 2 ? "Kvinner" : "Menn")); if (f) treff.push(f); }
  const lf = F.find((x: any) => x.dim === "Land" && x.verdi === ({ NO: "Norge", SE: "Sverige", DK: "Danmark" } as any)[c.land]); if (lf) treff.push(lf);
  if (!treff.length) return { poeng: null, tekst: "" };
  const snitt = Number(kn?.snitt || 0);
  const poeng = Math.round(treff.reduce((s, f) => s + f.per100, 0) / treff.length - snitt);
  return { poeng, tekst: `Meta-tall (${poeng >= 0 ? "+" : ""}${poeng} mot snittet ${snitt} kr per 100 kr): ${treff.map((f) => `${f.dim.toLowerCase()} ${f.verdi} ${f.per100 > 0 ? "+" : ""}${f.per100} kr per 100 kr`).join(", ")}.` };
}
// Ingen Advantage+ kreative tillegg (Meta skal ikke endre videoene eller tekstene våre).
// Meta har endret dette flere ganger, så vi prøver samlet «standard_enhancements» først og så hver funksjon for seg.
const UT = { enroll_status: "OPT_OUT" };
const META_UTEN_AUTO_VALG = [
  JSON.stringify({ creative_features_spec: { standard_enhancements: UT } }),
  JSON.stringify({ creative_features_spec: { image_touchups: UT, text_optimizations: UT, inline_comment: UT, video_auto_crop: UT, image_template: UT, enhance_cta: UT, image_brightness_and_contrast: UT } }),
  JSON.stringify({ creative_features_spec: { image_touchups: UT, text_optimizations: UT, inline_comment: UT, video_auto_crop: UT } }),
];
// Lager kreativen med første variant Meta godtar, og husker hvilken som virket.
async function metaKreativ(felter: Record<string, string>, V: Record<string, string>) {
  const husket = Number((await getKv("meta_uten_auto")) || 0);
  const rekke = [husket, ...[0, 1, 2].filter((i) => i !== husket)];
  let sist: unknown = null;
  for (const i of rekke) {
    try { const r = await meta(`/${META_KONTO}/adcreatives`, {}, { ...felter, degrees_of_freedom_spec: META_UTEN_AUTO_VALG[i], ...V }); if (i !== husket) await setKv("meta_uten_auto", String(i)); return r; }
    catch (e) { sist = e; if (!/degrees_of_freedom|creative_features|enhancement|Invalid parameter/i.test(String((e as Error).message))) throw e; }
  }
  throw sist;
}

async function malAnnonse(gid: string) {
  const d = await tt("/smart_plus/ad/get/", { advertiser_id: ADV, page_size: 20, filtering: { adgroup_ids: [gid] } });
  return (d.list || []).find((x: any) => x.operation_status === "ENABLE") || (d.list || [])[0] || null;
}
const rens = (o: unknown) => JSON.parse(JSON.stringify(o, (_k, v) => (v === null ? undefined : v)), (_k, v) => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined) : v));
// TikTok: nye grupper skal bruke «Maximum results» (ingen målpris). Med målpris 200–290 kr leverte nye grupper 0 kr (des. 2026).
const utenMalpris = (o: Record<string, unknown>) => { for (const k of Object.keys(o)) if (/(bid|cost_cap|roas)/i.test(k)) delete o[k]; o.bid_type = "BID_TYPE_NO_BID"; return o; };
// TikTok: ikke la TikTok lage eget innhold (AI-video, musikkbytte, oversettelse/dubbing, karuseller) i annonsene våre.
const AUTO = /(auto|enhanc|refresh|dub|translat|carousel|aigc|smart_creative|generat)/i;
const utenAutoInnhold = (o: Record<string, unknown>) => {
  for (const [k, v] of Object.entries(o)) {
    if (!AUTO.test(k) || /identity/i.test(k)) continue;
    if (typeof v === "boolean") o[k] = false;
    else if (typeof v === "string" && /^(ON|ENABLE|ENABLED|OPEN|TRUE)$/i.test(v)) o[k] = /^ON$/i.test(v) ? "OFF" : /^OPEN$/i.test(v) ? "CLOSE" : /^TRUE$/i.test(v) ? "FALSE" : "DISABLE";
    else if (Array.isArray(v)) o[k] = [];
  }
  return o;
};

// Varianter TikTok lager selv (musikkbytte, AI-video, bildekaruseller, påklistret POV/sticker/CTA, oversetting).
// Des. 2026: CNB Test brukte 2 271 kr nesten bare på slike, 0 kjøp. De skal aldri brukes eller få penger.
const VARIANT = /(music_refresh|ai generated|aigc|auto carousel|carousel generation|-add_(pov|sticker|cta)|translat|dubb?ing|_dub_)/i;
const erVariant = (navn: unknown) => VARIANT.test(String(navn || ""));
// Varer som ikke er i salg ennå. Videoer av dem brukes ikke i annonser (peacoat: ca. 991 kr brukt før lansering).
async function ikkeISalg(): Promise<string[]> { return JSON.parse((await getKv("ikke_i_salg")) || '["peacoat"]'); }
const viserIkkeISalg = (navn: unknown, liste: string[]) => liste.some((v) => String(navn || "").toLowerCase().includes(v.toLowerCase()));
// Testplaner: få grupper med nok penger hver, så TikTok får data nok til å lære.
const MAKS_GRUPPER = 3, MIN_KR_GRUPPE = 500;
// Budsjettene du har satt i planen i appen (kr/dag per annonse). 0 eller tomt felt = ta ut den gruppa. Under 500 kr heves til 500.
function brukBudsjett(plan: any, liste: unknown) {
  if (!Array.isArray(liste)) return;
  plan.celler = plan.celler.map((c: any, i: number) => { const v = liste[i]; if (v === null || v === undefined || v === "") return c; const n = Math.round(Number(v)); return n > 0 ? { ...c, budsjett: Math.max(MIN_KR_GRUPPE, n) } : null; }).filter(Boolean);
  plan.per_dag = plan.celler.reduce((a: number, c: any) => a + c.budsjett, 0);
}

// Lenke per land: alltid cesarnoirblix.com, med riktig språk og valuta for landet.
const SPRAK_URL: Record<string, string> = { NO: "", SE: "/sv", DK: "/da", FI: "/fi", DE: "/de", AT: "/de", CH: "/de", NL: "/nl", BE: "/nl", FR: "/fr", GB: "/en", IE: "/en", US: "/en-us" };
function landLenke(base: string, land: string) {
  let u: URL;
  try { u = new URL(base || "https://cesarnoirblix.com/"); } catch { u = new URL("https://cesarnoirblix.com/"); }
  if (!/(^|\.)cesarnoirblix\.com$/i.test(u.hostname)) u = new URL("https://cesarnoirblix.com/");
  u.hostname = "cesarnoirblix.com"; u.protocol = "https:";
  const sti = u.pathname.replace(/^\/(sv|en-us|en|nb|da|de|fi|nl|fr)(?=\/|$)/, "") || "/";
  u.pathname = (SPRAK_URL[land] || "") + (sti === "/" && SPRAK_URL[land] ? "" : sti);
  u.searchParams.set("country", land || "NO");
  return u.toString();
}
// Skriver annonsetekstene om til svensk/dansk (ikke ordrett, men sånn en ung svenske/danske ville skrevet).
async function tekstTilLand(tekster: string[], land: string) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  const SPR: Record<string, [string, string]> = { SE: ["svensk", "svenske"], DK: ["dansk", "danske"], FI: ["finsk", "finne"], DE: ["tysk", "tysker"], AT: ["tysk (østerriksk)", "østerriker"], CH: ["tysk (sveitsisk)", "sveitser"], NL: ["nederlandsk", "nederlender"], BE: ["nederlandsk (flamsk)", "belgier"], FR: ["fransk", "franskmann"], GB: ["britisk engelsk", "brite"], IE: ["engelsk", "irlender"], US: ["amerikansk engelsk", "amerikaner"] };
  const sprak = SPR[land]?.[0] || "";
  if (!key || !sprak || !tekster.length) return tekster;
  const prompt = `Her er 5 TikTok-annonsetekster på norsk for klesmerket CNB. Skriv dem om til naturlig, muntlig ${sprak}, sånn en ung ${SPR[land][1]} på 20 ville skrevet det som caption. Ikke ordrett oversettelse. Behold tonen (små bokstaver, litt slang, ingen reklamespråk, ingen tankestrek). Fjern priser i norske kroner (skriv om setningen uten pris). Behold «10 %» og at det ikke trengs kode. Maks 90 tegn hver.
Tekstene: ${JSON.stringify(tekster)}
Svar KUN med JSON: {"tekster":["...","...","...","...","..."]}`;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 4000, messages: [{ role: "user", content: prompt }] }) }).then((x) => x.json());
    const m = (r.content || []).map((c: any) => c.text || "").join("").match(/\{[\s\S]*\}/);
    const ut = m ? (JSON.parse(m[0]).tekster || []).map((t: string) => String(t).replace(/#/g, "").trim().slice(0, 100)).filter(Boolean) : [];
    return ut.length ? ut : tekster;
  } catch { return tekster; }
}

// Feil vi har gjort og regelen appen følger etterpå. Hver lærdom gjelder én plattform: TikTok og Meta lærer hver for seg
// (ulike målgrupper, sporing og kostnader, Meta-partneren tar 10 %). Nye lærdommer legges til med hva: "ny_laerdom".
const LAERDOMMER = [
  { dato: "2026-12-01", plattform: "tiktok", feil: "Nye testgrupper med målpris 200–290 kr brukte 0 kr.", regel: "Nye grupper bruker «Maximum results» uten målpris (utenMalpris)." },
  { dato: "2026-12-01", plattform: "tiktok", feil: "TikTok la på AI-innhold (oversett/dub, musikk-refresh, karuseller) av seg selv.", regel: "Alt automatisk/AI-innhold er av på alle nye annonser (utenAutoInnhold)." },
  { dato: "2026-12-02", plattform: "tiktok", feil: "Nødbremsen stoppet alle kampanjer på dag 1 av en ny test (ca. 250 kr per gruppe, fortsatt i læring).", regel: "Nødbremsen teller ikke tap fra grupper under 3 dager gamle som har brukt under 450 kr. De vurderes av regelen «450 kr uten kjøp» i stedet." },
  { dato: "2026-12-03", plattform: "tiktok", feil: "Testen 1.–2. des brukte ca. 2 270 kr nesten bare på varianter TikTok laget selv (musikkbytte, AI-video, karuseller, POV/sticker), 0 kjøp. Kopierte grupper tok med variantene.", regel: "Bare våre egne videoer brukes. Varianter avvises når planen lages, når den godkjennes, og sjekkes i TikTok etter publisering. Grupper der varianter bruker 200 kr uten kjøp skrus av." },
  { dato: "2026-12-03", plattform: "tiktok", feil: "Ca. 991 kr ble brukt på peacoat-videoer før peacoaten var i salg.", regel: "Videoer av varer som ikke er i salg brukes ikke (liste: ikke_i_salg, nå peacoat)." },
  { dato: "2026-12-03", plattform: "tiktok", feil: "8 grupper à 250–300 kr/dag ga hver gruppe for lite data. CPM ca. 14 kr og nesten ingen kjøp.", regel: "Testplaner har maks 3 grupper og minst 500 kr/dag per gruppe." },
  { dato: "2026-12-03", plattform: "meta", feil: "Starter Meta-tester med det vi lærte på TikTok.", regel: "Maks 3 grupper, minst 500 kr/dag hver, ingen målpris, ingen Advantage+ kreative tillegg, bare egne videoer. Autopiloten skrur av Meta-tester som taper, med Metas egne tall." },
  { dato: "2026-12-03", plattform: "meta", feil: "Regelen «450 kr uten kjøp» var for streng for Meta: et kjøp koster i snitt ca. 390 kr der, og kjøp rapporteres sent.", regel: "Meta-tester skrus av etter 1000 kr uten kjøp (og minst 2 dager), ROAS under halve grensen etter 1500 kr, eller under 4,9 etter 2500 kr." },
  { dato: "2026-12-02", plattform: "alle", feil: "Fare for å blande TikTok- og Meta-tall.", regel: "TikTok-tall styrer bare TikTok, Meta-tall styrer bare Meta: egne vinnere, målgrupper og null-grense (TikTok ca. 3,2, Meta ca. 4,9)." },
];
async function laerdommer(plattform?: string) {
  const egne = JSON.parse((await getKv("laerdommer")) || "[]");
  const alle = [...egne, ...LAERDOMMER].sort((a: any, b: any) => String(b.dato).localeCompare(String(a.dato)));
  return plattform ? alle.filter((l: any) => l.plattform === plattform || l.plattform === "alle") : alle;
}
// Hvor mye som er brukt i dag i nye testgrupper som fortsatt lærer (under 3 dager gamle og under 450 kr i dag).
// De holdes utenfor nødbremsen, fordi regelen «450 kr uten kjøp» allerede tar dem én og én.
async function iDagLaering() {
  const naa = Date.now();
  const nye = new Set((await spGet("/smart_plus/adgroup/get/")).filter((g: any) => g.operation_status === "ENABLE" && g.create_time && naa - Date.parse(String(g.create_time).replace(" ", "T") + "Z") < 3 * 864e5).map((g: any) => String(g.adgroup_id)));
  if (!nye.size) return { brukt: 0, salg: 0 };
  const rep = await tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_ADGROUP", dimensions: ["adgroup_id"], metrics: ["spend", "complete_payment_roas"], start_date: dag(0), end_date: dag(0), page_size: 200 });
  let brukt = 0, salg = 0;
  for (const x of rep.list || []) {
    const br = Number(x.metrics.spend || 0);
    if (nye.has(String(x.dimensions.adgroup_id)) && br < 450) { brukt += br; salg += br * Number(x.metrics.complete_payment_roas || 0); }
  }
  return { brukt, salg };
}

const STD = { maks_dag: 2500, min_roas: 2.5, maks_tap: 1500, auto_skaler: false, nodbrems_auto: false };
async function innst() { return { ...STD, ...JSON.parse((await getKv("innstillinger")) || "{}") }; }
async function iDag() {
  const d = await tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_ADVERTISER", dimensions: ["stat_time_day"], metrics: ["spend", "complete_payment", "total_complete_payment_rate", "complete_payment_roas"], start_date: dag(0), end_date: dag(0) });
  const m = d.list?.[0]?.metrics || {};
  return { brukt: Number(m.spend || 0), roas: Number(m.complete_payment_roas || 0), kjop: Number(m.complete_payment || 0) };
}
async function settStatus(ids: string[], st: "ENABLE" | "DISABLE") {
  for (let i = 0; i < ids.length; i += 20) await tt("/smart_plus/campaign/status/update/", null, { advertiser_id: ADV, campaign_ids: ids.slice(i, i + 20), operation_status: st });
}
async function nodbrems(hvorfor: string) {
  const k = (await spGet("/smart_plus/campaign/get/")).filter((x: any) => x.operation_status === "ENABLE");
  const ids = k.map((x: any) => x.campaign_id);
  if (ids.length) await settStatus(ids, "DISABLE");
  await setKv("nodbrems", JSON.stringify({ tid: new Date().toISOString(), ids, hvorfor }));
  await logg("Nødbrems", { antall: ids.length, hvorfor, navn: k.map((x: any) => x.campaign_name).join(", ") });
  return ids.length;
}
async function autopilot(av: string) {
  const s = await innst();
  const ut: string[] = [];
  if ((await getKv("nodbrems"))) return { ut: ["Nødbremsen er på. Ingenting gjort."] };
  const d = await iDag();
  // Tap regnes uten nye grupper som fortsatt lærer (se LAERDOMMER 2026-12-02).
  const l = await iDagLaering().catch(() => ({ brukt: 0, salg: 0 }));
  const tapIDag = (d.brukt - l.brukt) - (d.brukt * d.roas - l.salg) * MARGIN.blandet;
  if (s.nodbrems_auto && (d.brukt > s.maks_dag * 1.15 || (d.brukt - l.brukt > 800 && tapIDag > s.maks_tap))) {
    const n = await nodbrems(d.brukt > s.maks_dag * 1.15 ? `Brukt ${Math.round(d.brukt)} kr i dag, over grensen ${s.maks_dag} kr` : `Tap i dag ca. ${Math.round(tapIDag)} kr, over grensen ${s.maks_tap} kr`);
    return { ut: [`Nødbrems: ${n} kampanjer skrudd av.`] };
  }
  const k = (await kampanjer(7)).kampanjer;
  const naa = Date.now();
  for (const c of k.filter((c: any) => c.status === "Active" && !/^CNB Test/.test(c.navn))) {
    const ny = c.laget && naa - Date.parse(c.laget.replace(" ", "T") + "Z") < 3 * 864e5;
    let hvorfor = "";
    if (c.brukt >= 450 && !c.kjop && !(ny && c.brukt < 450)) hvorfor = `${Math.round(c.brukt)} kr brukt siste 7 dager uten kjøp`;
    else if (c.brukt >= 1000 && c.roas > 0 && c.roas < c.be * 0.5) hvorfor = `ROAS ${c.roas} er under halvparten av grensen ${c.be}`;
    else if (c.brukt >= 1500 && c.roas < c.be) hvorfor = `ROAS ${c.roas} siste 7 dager er under null-grensen ${c.be} etter ${Math.round(c.brukt)} kr`;
    if (hvorfor) { await settStatus([c.id], "DISABLE"); await logg("Skrudd av", { id: c.id, navn: c.navn, hvorfor, av }); ut.push(`Skrudd av: ${c.navn}`); }
  }
  // TikTok-varianter som bruker penger: skru av gruppa hvis variantene har brukt 200 kr i dag uten kjøp.
  try {
    const stopp = await ikkeISalg();
    const vr = await tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_AD", dimensions: ["ad_id"], metrics: ["ad_name", "adgroup_id", "adgroup_name", "spend", "complete_payment"], start_date: dag(0), end_date: dag(0), page_size: 1000 });
    const pr: Record<string, { navn: string; brukt: number; kjop: number }> = {};
    for (const x of vr.list || []) {
      if (!erVariant(x.metrics.ad_name) && !viserIkkeISalg(x.metrics.ad_name, stopp)) continue;
      const o = pr[x.metrics.adgroup_id] ||= { navn: x.metrics.adgroup_name, brukt: 0, kjop: 0 };
      o.brukt += Number(x.metrics.spend || 0); o.kjop += Number(x.metrics.complete_payment || 0);
    }
    const aktiveG = new Set((await spGet("/smart_plus/adgroup/get/")).filter((g: any) => g.operation_status === "ENABLE").map((g: any) => String(g.adgroup_id)));
    for (const [gid, o] of Object.entries(pr)) {
      if (o.brukt >= 200 && !o.kjop && aktiveG.has(String(gid))) {
        await tt("/smart_plus/adgroup/status/update/", null, { advertiser_id: ADV, adgroup_ids: [gid], operation_status: "DISABLE" });
        await logg("Skrudd av: TikTok-varianter", { id: gid, navn: o.navn, hvorfor: `${Math.round(o.brukt)} kr i dag på videoer TikTok har laget selv eller varer som ikke er i salg, uten kjøp`, av });
        ut.push(`Skrudd av (TikTok-varianter): ${o.navn}`);
      }
    }
  } catch (e) { await logg("Variant-sjekk feilet", { feil: String((e as Error).message || e).slice(0, 200) }); }
  // Meta-tester laget av appen: samme regler som TikTok-testene, men med Metas egne tall og null-grense (4,9).
  // Bare grupper i «CNB Meta Test (app)». Andre Meta-kampanjer rører autopiloten ikke.
  try {
    const mk = await getKv("meta_test_kampanje");
    if (mk && Deno.env.get("META_TOKEN")) {
      const [ins, sets] = await Promise.all([
        meta(`/${mk}/insights`, { level: "adset", fields: "adset_id,adset_name,spend,actions,action_values", time_range: JSON.stringify({ since: dag(6), until: dag(0) }), limit: "200" }),
        meta(`/${mk}/adsets`, { fields: "id,effective_status,created_time", limit: "200" }),
      ]);
      const laget: Record<string, string> = Object.fromEntries((sets.data || []).map((x: any) => [x.id, x.created_time]));
      const aktive = new Set((sets.data || []).filter((x: any) => x.effective_status === "ACTIVE").map((x: any) => x.id));
      for (const x of ins.data || []) {
        if (!aktive.has(x.adset_id)) continue;
        const br = Number(x.spend || 0), kj = metaKjop(x.actions), ro = br ? metaKjop(x.action_values) / br : 0;
        let hv = "";
        // Meta får mer rom enn TikTok: et kjøp koster i snitt ca. 390 kr på Meta, og kjøp rapporteres med forsinkelse.
        const alder = laget[x.adset_id] ? (Date.now() - Date.parse(laget[x.adset_id])) / 864e5 : 99;
        if (br >= 1000 && !kj && alder >= 2) hv = `${Math.round(br)} kr brukt uten kjøp`;
        else if (br >= 1500 && ro < META_BE * 0.5) hv = `ROAS ${ro.toFixed(2)} er under halvparten av grensen ${META_BE}`;
        else if (br >= 2500 && ro < META_BE) hv = `ROAS ${ro.toFixed(2)} er under null-grensen ${META_BE} etter ${Math.round(br)} kr`;
        if (hv) { await meta(`/${x.adset_id}`, {}, { status: "PAUSED" }); await logg("Test skrudd av", { id: x.adset_id, navn: x.adset_name, hvorfor: hv, plattform: "Meta", av }); ut.push(`Meta-test skrudd av: ${x.adset_name}`); }
      }
    }
  } catch (e) { await logg("Meta-sjekk feilet", { feil: String((e as Error).message || e).slice(0, 200) }); }
  // Én gang per dag: lagre gårsdagens (og siste 7 dagers) resultater per annonse i databasen, så ingenting glemmes.
  const idag = dag(0);
  if (Deno.env.get("META_TOKEN") && (await getKv("meta_snap_dag")) !== idag) { try { await metaKunnskap(true); await setKv("meta_snap_dag", idag); ut.push("Meta-kunnskap oppdatert"); } catch (e) { await logg("Meta-kunnskap feilet", { feil: String((e as Error).message || e).slice(0, 200) }); } }
  if ((await getKv("snap_dag")) !== idag) { try { const n = await snapshot(dag(7), dag(1)); await setKv("snap_dag", idag); ut.push(`Lagret ${n} resultat-rader`); } catch (e) { await logg("Lagring av resultater feilet", { feil: String((e as Error).message || e) }); } }
  // Testcellene i testkampanjen vurderes én og én (annonsegruppe-nivå).
  const kid = await getKv("test_kampanje");
  if (kid) {
    const rep = await tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_ADGROUP", dimensions: ["adgroup_id"], metrics: ["adgroup_name", "spend", "complete_payment", "complete_payment_roas"], start_date: dag(6), end_date: dag(0), filtering: [{ field_name: "campaign_ids", filter_type: "IN", filter_value: JSON.stringify([kid]) }], page_size: 200 });
    const aktive = new Set((await spGet("/smart_plus/adgroup/get/")).filter((g: any) => g.campaign_id === kid && g.operation_status === "ENABLE").map((g: any) => g.adgroup_id));
    for (const x of rep.list || []) {
      const id = x.dimensions.adgroup_id; if (!aktive.has(id)) continue;
      const br = Number(x.metrics.spend), kj = Number(x.metrics.complete_payment), ro = Number(x.metrics.complete_payment_roas), nv = x.metrics.adgroup_name;
      const be = 1 / MARGIN[produkt(nv)];
      let hv = "";
      if (br >= 450 && !kj) hv = `${Math.round(br)} kr brukt uten kjøp`;
      else if (br >= 1000 && ro < be * 0.5) hv = `ROAS ${ro} er under halvparten av grensen`;
      else if (br >= 1500 && ro < be) hv = `ROAS ${ro} er under null-grensen etter ${Math.round(br)} kr`;
      if (hv) { await tt("/smart_plus/adgroup/status/update/", null, { advertiser_id: ADV, adgroup_ids: [id], operation_status: "DISABLE" }); await logg("Test skrudd av", { id, navn: nv, hvorfor: hv, av }); ut.push(`Test skrudd av: ${nv}`); }
    }
  }
  if (s.auto_skaler) {
    const sist = JSON.parse((await getKv("sist_skalert")) || "{}");
    const aktive = k.filter((c: any) => c.status === "Active" && !ut.includes(`Skrudd av: ${c.navn}`));
    let total = aktive.reduce((a: number, c: any) => a + (c.budsjett || 0), 0);
    for (const c of aktive) {
      if (!(c.roas >= Math.max(c.be * 1.3, s.min_roas) && c.kjop >= 3 && c.budsjett)) continue;
      if (sist[c.id] && naa - sist[c.id] < 23 * 3600e3) continue;
      const okning = Math.round(c.budsjett * 0.2);
      if (total + okning > s.maks_dag) { ut.push(`Ikke økt (taket ${s.maks_dag} kr/dag): ${c.navn}`); continue; }
      const r = await okBudsjett(c.id, av); total += okning; sist[c.id] = naa;
      ut.push(`Budsjett +20 %: ${c.navn} (${r.fra} → ${r.til} kr)`);
    }
    await setKv("sist_skalert", JSON.stringify(sist));
  }
  await setKv("autopilot_sist", JSON.stringify({ tid: new Date().toISOString(), ut, iDag: d }));
  return { ut, iDag: d };
}
async function okBudsjett(id: string, av: string) {
  const k = (await spGet("/smart_plus/campaign/get/")).find((x: any) => x.campaign_id === id);
  if (!k) throw new Error("Fant ikke kampanjen");
  if (k.budget_mode !== "BUDGET_MODE_INFINITE" && Number(k.budget) > 0) {
    const nytt = Math.round(Number(k.budget) * 1.2);
    await tt("/smart_plus/campaign/update/", null, { advertiser_id: ADV, campaign_id: id, budget: nytt });
    await logg("Budsjett +20 %", { id, navn: k.campaign_name, fra: Number(k.budget), til: nytt, av });
    return { fra: Number(k.budget), til: nytt };
  }
  const gr = (await spGet("/smart_plus/adgroup/get/")).filter((g: any) => g.campaign_id === id && g.operation_status === "ENABLE" && Number(g.budget) > 0);
  if (!gr.length) throw new Error("Fant ikke noe budsjett å øke på denne kampanjen.");
  const fra = gr.reduce((a: number, g: any) => a + Number(g.budget), 0);
  await tt("/smart_plus/adgroup/budget/update/", null, { advertiser_id: ADV, budget: gr.map((g: any) => ({ adgroup_id: g.adgroup_id, budget: Math.round(Number(g.budget) * 1.2) })) });
  const til = gr.reduce((a: number, g: any) => a + Math.round(Number(g.budget) * 1.2), 0);
  await logg("Budsjett +20 %", { id, navn: k.campaign_name, fra, til, av });
  return { fra, til };
}
async function kreativer(dager: number) {
  const rep = await tt("/report/integrated/get/", {
    advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_AD", dimensions: ["ad_id"],
    metrics: ["ad_name", "campaign_name", "spend", "complete_payment", "complete_payment_roas", "ctr", "video_watched_2s", "video_play_actions", "average_video_play", "impressions"],
    start_date: dag(dager - 1), end_date: dag(0), page_size: 500,
  });
  const rows = (rep.list || []).filter((x: any) => Number(x.metrics.spend) > 0);
  const ids = rows.map((x: any) => x.dimensions.ad_id);
  const info: Record<string, any> = {};
  for (let i = 0; i < ids.length; i += 100) {
    const d = await tt("/ad/get/", { advertiser_id: ADV, page_size: 100, filtering: { ad_ids: ids.slice(i, i + 100) } });
    for (const a of d.list || []) info[a.ad_id] = a;
  }
  const perVideo: Record<string, any> = {};
  for (const x of rows) {
    const a = info[x.dimensions.ad_id] || {}; const m = x.metrics; const v = a.video_id || x.dimensions.ad_id;
    const o = perVideo[v] ||= { video_id: a.video_id || null, image_id: a.image_ids?.[0] || null, navn: m.ad_name, kampanje: m.campaign_name, adgroup_id: a.adgroup_id, brukt: 0, kjop: 0, verdi: 0, visninger: 0, avspill: 0, s2: 0, klikk: 0 };
    o.brukt += Number(m.spend); o.kjop += Number(m.complete_payment); o.verdi += Number(m.spend) * Number(m.complete_payment_roas);
    o.visninger += Number(m.impressions); o.avspill += Number(m.video_play_actions); o.s2 += Number(m.video_watched_2s); o.klikk += Number(m.impressions) * Number(m.ctr) / 100;
  }
  return Object.values(perVideo).map((o: any) => ({ ...o, roas: o.brukt ? Math.round((o.verdi / o.brukt) * 100) / 100 : 0, per_kjop: o.kjop ? Math.round(o.brukt / o.kjop) : null, hold2s: o.avspill ? Math.round((o.s2 / o.avspill) * 100) : null, ctr: o.visninger ? Math.round((o.klikk / o.visninger) * 10000) / 100 : null, fortjeneste: Math.round(o.verdi * MARGIN[produkt(o.kampanje + " " + o.navn)] - o.brukt) }))
    .sort((a: any, b: any) => b.fortjeneste - a.fortjeneste);
}

const LANDKODE: Record<string, string> = { "3144096": "Norge", "2661886": "Sverige", "2623032": "Danmark", "6252001": "USA", "2921044": "Tyskland", "2635167": "Storbritannia" };
async function snapshot(fra: string, til: string) {
  const rows: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const d = await tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_AD", dimensions: ["ad_id", "stat_time_day"], metrics: ["spend", "complete_payment", "complete_payment_roas", "impressions", "video_watched_2s", "video_play_actions", "campaign_name", "adgroup_name"], start_date: fra, end_date: til, page_size: 1000, page });
    rows.push(...(d.list || []).filter((x: any) => Number(x.metrics.spend) > 0));
    if (!d.page_info || page >= d.page_info.total_page) break;
  }
  const ids = [...new Set(rows.map((x) => x.dimensions.ad_id))];
  const info: Record<string, any> = {};
  for (let i = 0; i < ids.length; i += 100) {
    const d = await tt("/ad/get/", { advertiser_id: ADV, page_size: 100, filtering: { ad_ids: ids.slice(i, i + 100) } });
    for (const a of d.list || []) info[a.ad_id] = a;
  }
  const grp: Record<string, any> = {};
  for (const g of await spGet("/smart_plus/adgroup/get/")) grp[g.adgroup_id] = g;
  const ut = rows.map((x) => {
    const a = info[x.dimensions.ad_id] || {}; const g = grp[a.adgroup_id] || {}; const ts = g.targeting_spec || {}; const m = x.metrics;
    const land = (ts.location_ids || []).map((l: string) => LANDKODE[l] || l).join("+") || "ukjent";
    const alder = g.targeting_optimization_mode === "MANUAL" && ts.age_groups?.length ? ts.age_groups.join("+").replace(/AGE_/g, "").replace(/_/g, "-") : "auto";
    const brukt = Number(m.spend), verdi = brukt * Number(m.complete_payment_roas || 0);
    return { dato: String(x.dimensions.stat_time_day).slice(0, 10), ad_id: x.dimensions.ad_id, video_id: a.video_id || null, adgroup_id: a.adgroup_id || null, kampanje: m.campaign_name, gruppe: m.adgroup_name, land, alder, produkt: produkt(m.campaign_name + " " + m.adgroup_name), brukt, kjop: Number(m.complete_payment || 0), verdi, visninger: Number(m.impressions || 0), avspill: Number(m.video_play_actions || 0), s2: Number(m.video_watched_2s || 0) };
  });
  for (let i = 0; i < ut.length; i += 500) await db.from("annonse_resultater").upsert(ut.slice(i, i + 500), { onConflict: "dato,ad_id" });
  return ut.length;
}
async function kunnskap() {
  const alle: any[] = [];
  for (let fra = 0; fra < 100000; fra += 1000) { const { data } = await db.from("annonse_resultater").select("*").range(fra, fra + 999); alle.push(...(data || [])); if (!data || data.length < 1000) break; }
  const T = JSON.parse((await getKv("tagger")) || "{}");
  const grp: Record<string, any> = {};
  const add = (dim: string, verdi: string, r: any) => { if (!verdi) return; const k = dim + "|" + verdi; const o = grp[k] ||= { dim, verdi, brukt: 0, salg: 0, fort: 0, kjop: 0, videoer: new Set(), dager: new Set() }; o.brukt += r.brukt; o.salg += r.verdi; o.kjop += r.kjop; o.fort += r.verdi * MARGIN[r.produkt || "blandet"] - r.brukt; if (r.video_id) o.videoer.add(r.video_id); o.dager.add(r.dato); };
  for (const r of alle) {
    if ((r.plattform || "tiktok") !== "tiktok") continue; // TikTok og Meta lærer hver for seg
    r.brukt = Number(r.brukt); r.verdi = Number(r.verdi); r.kjop = Number(r.kjop);
    add("Land", r.land, r); add("Alder", r.alder, r); add("Produkt", r.produkt, r);
    const t = T[r.video_id];
    if (t) { add("Type video", t.type, r); add("Personer", t.personer + " pers", r); add("Lys", t.lys, r); add("Tekst på video", t.tekst, r); }
  }
  const ut = Object.values(grp).map((o: any) => ({ dim: o.dim, verdi: o.verdi, brukt: Math.round(o.brukt), kjop: o.kjop, roas: o.brukt ? Math.round((o.salg / o.brukt) * 100) / 100 : 0, fortjeneste: Math.round(o.fort), per100: o.brukt ? Math.round((o.fort / o.brukt) * 100) : 0, videoer: o.videoer.size, dager: o.dager.size, sikkerhet: o.brukt >= 3000 && o.kjop >= 10 ? "sikker" : o.brukt >= 1000 ? "middels" : "lite data" }));
  const fra = alle.reduce((a, r) => (!a || r.dato < a ? r.dato : a), ""), til = alle.reduce((a, r) => (r.dato > a ? r.dato : a), "");
  return { fra, til, rader: alle.length, brukt: Math.round(alle.reduce((a, r) => a + r.brukt, 0)), funn: ut.sort((a, b) => a.dim.localeCompare(b.dim) || b.per100 - a.per100) };
}

async function organiskKunnskap() {
  const alle: any[] = [];
  for (let fra = 0; fra < 20000; fra += 1000) { const { data } = await db.from("annonse_organisk").select("data").range(fra, fra + 999); alle.push(...(data || []).map((x: any) => x.data)); if (!data || data.length < 1000) break; }
  const med = (a: number[]) => { const s = a.filter((x) => !isNaN(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const grp: Record<string, any> = {};
  for (const v of alle) for (const [dim, val] of [["Format", v.format], ["Kategori", v.kategori], ["Lengde", v.lengde_gruppe], ["Språk", v.sprak], ["Teksttype", v.teksttype], ["Ukedag", v.ukedag], ["Klokkeslett", v.klokke ? String(v.klokke).slice(0, 2) + ":00" : null], ["Start (2 sek)", v.hold_2s == null ? null : v.hold_2s >= 60 ? "60 %+ ser etter 2 sek" : v.hold_2s >= 50 ? "50–59 %" : "under 50 %"]]) {
    if (!val) continue; const o = grp[dim + "|" + val] ||= { dim, verdi: val, n: 0, views: [], ganger: [], hold: [] };
    o.n++; o.views.push(Number(v.views)); o.ganger.push(Number(v.ganger_vanlig)); if (v.hold_2s != null) o.hold.push(Number(v.hold_2s));
  }
  const funn = Object.values(grp).filter((o: any) => o.n >= 5).map((o: any) => ({ dim: o.dim, verdi: o.verdi, videoer: o.n, median_views: med(o.views), ganger_vanlig: med(o.ganger), hold_2s: med(o.hold) })).sort((a: any, b: any) => a.dim.localeCompare(b.dim) || (b.ganger_vanlig || 0) - (a.ganger_vanlig || 0));
  return { videoer: alle.length, funn, publikum: JSON.parse((await getKv("publikum")) || "null") };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = new URL(req.url);

  // 1) TikTok sender brukeren hit etter «Confirm». Bytt koden mot en nøkkel og lagre den.
  const code = url.searchParams.get("auth_code");
  if (req.method === "GET" && code) {
    const r = await fetch(API + "/oauth2/access_token/", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: Deno.env.get("TIKTOK_APP_ID"), secret: Deno.env.get("TIKTOK_SECRET"), auth_code: code }),
    }).then((r) => r.json());
    if (r.code === 0 && r.data?.access_token) {
      await setKv("tiktok_token", r.data.access_token);
      await logg("TikTok koblet til", { kontoer: r.data.advertiser_ids });
      return Response.redirect(APP + "?tiktok=ok", 302);
    }
    return Response.redirect(APP + "?tiktok=feil", 302);
  }

  // 2) Timeplanen i databasen kjører autopiloten hver time.
  const cron = req.headers.get("x-cron") || "";
  if (cron && cron === Deno.env.get("CRON_KEY")) {
    try { return json(await autopilot("autopilot (hver time)")); } catch (e) { await logg("Autopilot feilet", { feil: String((e as Error).message || e) }); return json({ feil: String(e) }, 500); }
  }

  // 3) Alt annet krever koden til appen.
  const tok = req.headers.get("x-cnb") || "";
  if (!tok || (await sha(tok)) !== Deno.env.get("CNB_APP_HASH")) return json({ feil: "Ikke tilgang" }, 401);

  try {
    const b = req.method === "POST" ? await req.json() : Object.fromEntries(url.searchParams);
    const hva = b.hva || "tall";
    if (hva === "status") return json({ tiktok: !!(await getKv("tiktok_token")) });
    if (hva === "tall") {
      const d = Math.min(Math.max(Number(b.dager) || 7, 1), 30);
      const [t, m] = await Promise.all([kampanjer(d), metaKampanjer(d).then((k) => ({ k }), (e) => ({ feil: String((e as Error).message || e) }))]);
      return json({ ...t, meta: (m as any).k || null, meta_feil: (m as any).feil || null });
    }
    if (hva === "av" || hva === "pa") {
      const id = String(b.id);
      if (b.plattform === "Meta") await meta(`/${id}`, {}, { status: hva === "av" ? "PAUSED" : "ACTIVE" });
      else await tt("/smart_plus/campaign/status/update/", null, { advertiser_id: ADV, campaign_ids: [id], operation_status: hva === "av" ? "DISABLE" : "ENABLE" });
      await logg(hva === "av" ? "Skrudd av" : "Skrudd på", { id, navn: b.navn, plattform: b.plattform === "Meta" ? "Meta" : "TikTok", av: "knapp i appen" });
      return json({ ok: true });
    }
    if (hva === "budsjett") return json({ ok: true, ...(await okBudsjett(String(b.id), "knapp i appen")) });
    if (hva === "innstillinger") {
      if (b.sett) await setKv("innstillinger", JSON.stringify({ ...(await innst()), ...b.sett }));
      return json({ innstillinger: await innst(), nodbrems: JSON.parse((await getKv("nodbrems")) || "null"), sist: JSON.parse((await getKv("autopilot_sist")) || "null") });
    }
    if (hva === "autopilot") return json(await autopilot("autopilot (knapp i appen)"));
    if (hva === "nodbrems") return json({ ok: true, antall: await nodbrems("Trykket på nødbremsen i appen") });
    if (hva === "start_igjen") {
      const n = JSON.parse((await getKv("nodbrems")) || "null");
      if (n?.ids?.length) await settStatus(n.ids, "ENABLE");
      await db.from("annonse_kv").delete().eq("key", "nodbrems");
      await logg("Startet igjen etter nødbrems", { antall: n?.ids?.length || 0 });
      return json({ ok: true, antall: n?.ids?.length || 0 });
    }
    if (hva === "kreativer") return json({ kreativer: await kreativer(Math.min(Number(b.dager) || 30, 30)) });
    if (hva === "land") {
      const d = await tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "AUDIENCE", data_level: "AUCTION_ADVERTISER", dimensions: ["country_code"], metrics: ["spend", "complete_payment", "complete_payment_roas", "impressions"], start_date: dag(29), end_date: dag(0), page_size: 50 });
      return json({ land: (d.list || []).map((x: any) => ({ land: x.dimensions.country_code, brukt: Number(x.metrics.spend), kjop: Number(x.metrics.complete_payment), roas: Number(x.metrics.complete_payment_roas), fortjeneste: Math.round(Number(x.metrics.spend) * Number(x.metrics.complete_payment_roas) * MARGIN.blandet - Number(x.metrics.spend)) })).filter((x: any) => x.brukt > 0).sort((a: any, b: any) => b.brukt - a.brukt) });
    }
    if (hva === "sporing") {
      const d = await tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_ADVERTISER", dimensions: ["stat_time_day"], metrics: ["spend", "complete_payment", "clicks"], start_date: dag(6), end_date: dag(0) });
      const sum = (k: string) => (d.list || []).reduce((a: number, x: any) => a + Number(x.metrics[k] || 0), 0);
      return json({ kjop: sum("complete_payment"), klikk: sum("clicks"), brukt: sum("spend") });
    }
    if (hva === "omslag") {
      const ids = (b.video_ids || []).map(String).slice(0, 60); const ut: Record<string, string> = {};
      for (let i = 0; i < ids.length; i += 60) { const inf = await tt("/file/video/ad/info/", { advertiser_id: ADV, video_ids: ids.slice(i, i + 60) }); for (const v of inf.list || []) ut[v.video_id] = v.video_cover_url || v.preview_url || ""; }
      return json({ omslag: ut });
    }
    if (hva === "organisk_uri") {
      // Kobling fra TikTok sin fil-ID (v24044…) til innlegget og hvor bra det gikk organisk.
      const k = JSON.parse((await getKv("organisk_uri")) || "{}");
      if (b.sett) { Object.assign(k, b.sett); await setKv("organisk_uri", JSON.stringify(k)); await setKv("organisk_uri_sist", new Date().toISOString()); }
      return json({ antall: Object.keys(k).length, sist: await getKv("organisk_uri_sist") });
    }
    if (hva === "ranger") {
      // Rangerer filer etter hvor bra samme video gikk organisk på TikTok. Ukjente havner sist.
      const k = JSON.parse((await getKv("organisk_uri")) || "{}");
      const ids = Object.values(k).map((x: any) => String(x.id));
      const org: Record<string, any> = {};
      for (let i = 0; i < ids.length; i += 200) { const { data } = await db.from("annonse_organisk").select("id,data").in("id", ids.slice(i, i + 200)); for (const r of data || []) org[r.id] = r.data; }
      const alle = Object.values(k).map((x: any) => Number(x.views) || 0).sort((a, c) => a - c);
      const median = alle.length ? alle[Math.floor(alle.length / 2)] || 1 : 1;
      const ut = (b.navn || []).map((n: string, i: number) => {
        const base = String(n).replace(/^\d+-/, "").replace(/\.[^.]+$/, "");
        const hit = k[base];
        if (!hit) return { navn: n, i, kjent: false, score: -1, hvorfor: "Fant ikke videoen på TikTok-profilen" };
        const o = org[String(hit.id)] || {};
        const score = Number(o.ganger_vanlig) || (Number(hit.views) || 0) / median;
        return { navn: n, i, kjent: true, score: Math.round(score * 100) / 100, views: hit.views, hold_2s: o.hold_2s ?? null, hvorfor: `${Number(hit.views).toLocaleString("nb-NO")} visninger (${(Math.round(score * 10) / 10).toString().replace(".", ",")}x vanlig)` };
      }).sort((a: any, c: any) => c.score - a.score || a.i - c.i);
      return json({ rangert: ut });
    }
    if (hva === "oversett") {
      // Oversetter en HTML-bit (f.eks. vilkår eller personvern) til et annet språk med Claude. Lagrer svaret i kv så det kan hentes igjen.
      const key = Deno.env.get("ANTHROPIC_API_KEY");
      const sprak = String(b.sprak || ""), html = String(b.html || ""), id = String(b.id || "");
      if (!key || !sprak || !html) return json({ feil: "mangler sprak eller html" }, 400);
      const prompt = `Oversett denne HTML-teksten fra norsk til ${sprak}. Det er juridisk tekst for nettbutikken CNB (klær). Oversett presist og naturlig, med de vanlige juridiske uttrykkene på ${sprak}. Behold ALL HTML nøyaktig som den er (tagger, lenker, href, id-er). Ikke oversett navn på norske lover, men du kan legge til en kort forklaring i parentes første gang. Ikke endre e-postadresser, adresser, organisasjonsnummer eller lenker. Hvis teksten allerede har en del på ${sprak}, behold den. ${b.notat || ""}
Svar KUN med den oversatte HTML-en, ingen forklaring.

${html}`;
      const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 16000, messages: [{ role: "user", content: prompt }] }) }).then((x) => x.json());
      const ut = (r.content || []).map((c: any) => c.text || "").join("").replace(/^```(?:html)?\s*|\s*```$/g, "").trim();
      if (!ut) return json({ feil: r.error?.message || "tomt svar" }, 500);
      if (id) await setKv("oversatt_" + id, ut);
      return json({ html: ut });
    }
    if (hva === "hent_oversatt") return json({ html: await getKv("oversatt_" + String(b.id || "")) });
    if (hva === "husk_videoer") {
      const k = JSON.parse((await getKv("videoer_lastet")) || "{}");
      if (b.sett) { Object.assign(k, b.sett); await setKv("videoer_lastet", JSON.stringify(k)); }
      return json({ antall: Object.keys(k).length });
    }
    if (hva === "tagger") {
      const t = JSON.parse((await getKv("tagger")) || "{}");
      if (b.sett) { Object.assign(t, b.sett); await setKv("tagger", JSON.stringify(t)); }
      return json({ tagger: t });
    }
    if (hva === "skriv_tekster") {
      // Claude skriver annonsetekster ut fra tankene dine, videoene og det vi har lært.
      const key = Deno.env.get("ANTHROPIC_API_KEY");
      if (!key) return json({ feil: "Mangler ANTHROPIC_API_KEY i Supabase." }, 400);
      const liste = JSON.parse((await getKv("mandagsliste")) || "null");
      const kn = await kunnskap().catch(() => null);
      const ma = await malAnnonse(String(b.adgroup_id || "1883089971056977"));
      const erMeta = b.plattform === "Meta"; // Meta-tekster lages uten TikTok-tall (TikTok og Meta lærer hver for seg)
      const tidligere = erMeta ? [] : (ma?.ad_text_list || []).map((x: any) => x.ad_text);
      const tagg = JSON.parse((await getKv("tagger")) || "{}");
      const vidInfo = (b.videoer || []).map((v: any) => tagg[v.video_id] ? `${tagg[v.video_id].type}, ${tagg[v.video_id].produkt}, ${tagg[v.video_id].personer} pers, ${tagg[v.video_id].lys}` : v.navn);
      const prompt = `Du skriver bildetekster til ${b.plattform === "Meta" ? "Instagram- og Facebook-annonser" : "TikTok-annonser"} for CNB (Cesar Noir Blix), et lite norsk klesmerke drevet av to unge gutter. Produkter: slim bootcut selvedge-jeans (14,7 oz, 1329 kr, 1196 kr etter rabatt) og hettegensere (slitt med vilje for en røff vintage-look, 1049 kr, 944 kr etter rabatt). Kunder: norske gutter 18–34, også jenter som kjøper til kjæresten. Akkurat nå får alle 10 % på alt, trukket automatisk i kassen uten kode. Det er bare noen få av hver størrelse.

Tankene til eieren om disse videoene:
"""${String(b.tanker || "").slice(0, 1500)}"""

Hva videoene viser: ${JSON.stringify(vidInfo).slice(0, 1200)}
Tekster som allerede kjører: ${JSON.stringify(tidligere).slice(0, 600)}
${erMeta ? "" : "Det vi har lært: "}${erMeta ? "" : JSON.stringify((liste?.laerdom || []).slice(0, 8).map((l: any) => l.tekst)).slice(0, 1500)}
${erMeta ? "" : "Organisk TikTok (hva som gir views, ganger vanlig): "}${erMeta ? "" : JSON.stringify(((await organiskKunnskap().catch(() => null))?.funn || []).filter((f: any) => f.videoer >= 10).slice(0, 30).map((f: any) => `${f.dim} ${f.verdi}: ${f.ganger_vanlig}x, ${f.hold_2s}% etter 2s`)).slice(0, 1500)}
Publikum: ${JSON.stringify((await getKv("publikum")) || "").slice(0, 600)}
${b.plattform === "Meta" ? `Meta-annonser som har solgt best på Meta (navn: fortjeneste per 100 kr brukt): ${JSON.stringify(((await metaKunnskap().catch(() => null))?.funn || []).filter((f: any) => f.dim === "Annonse").slice(0, 8).map((f: any) => `${f.verdi}: ${f.per100} kr`)).slice(0, 800)}` : `Bevist med tall (fortjeneste per 100 kr brukt): ${JSON.stringify((kn?.funn || []).filter((f: any) => f.sikkerhet !== "lite data").map((f: any) => `${f.dim} ${f.verdi}: ${f.per100} kr`)).slice(0, 1200)}`}

VIKTIGST: Teksten skal se ut som en vanlig norsk gutt på 20 skrev den som caption på sin egen TikTok. Ikke som en reklame. Folk scroller forbi alt som ser ut som en annonse.

Slik gjør klesmerker som lykkes (annonser som har gått i måneder):
- Én ting per tekst. Én påstand, ett problem eller én følelse. Ikke ramse opp.
- Start med det folk faktisk tenker: en innvending («krymper de ikke?»), et problem («lei av jeans som henger over skoen»), eller en sterk påstand («endelig en hettegenser som ikke ser billig ut etter tre vask»).
- Konkret og litt personlig: «vi», «jeg», «kompisen min», «mamma spurte». Ekte detaljer slår adjektiver.
- Kort. Helst 25–70 tegn. Muntlig norsk, gjerne små bokstaver, gjerne litt slang (lowkey, ass, bro, sykt) men ikke overdriv.
- Passer til videoen uten å gjenta teksten som allerede står i videoen.
- EIEREN VIL HA: FOMO og 10 %-rabatten. Minst 3 av 5 tekster skal nevne 10 % (ingen kode), og flere skal gi følelsen av at det kan bli for sent (få i hver størrelse, størrelsen din kan bli borte, når den er utsolgt er den utsolgt). Ikke si at rabatten slutter på en dato eller at noe er utsolgt hvis du ikke har fått det oppgitt.

ALDRI bruk: «oppgrader», «perfekt», «tidløs», «eleganse», «garderobe», «opplev», «møt», «din tur», «nå er det», «kvalitet som», «laget for deg», «stil og komfort», tankestrek (– eller —), kolon i midten av setningen, tre ting på rad, utropstegn mer enn én gang, hashtags, falske datoer eller frister, eller tall og anmeldelser du ikke har fått oppgitt.
Maks én emoji, og bare hvis den er naturlig. Maks 90 tegn.

Eksempler på tonen (ikke kopier):
dårlig: «Oppgrader garderoben med tidløse selvedge-jeans – kvalitet som varer!»
bra: «kompisen spurte hvor jeg fikk jeansen fra. dette er svaret»
dårlig: «Opplev komforten i vår nye hettegenser. Perfekt til høsten.»
bra: «vil heller fryse enn å gå i dunjakke, men denne hettegenseren hjelper»
bra: «trodde ikke 1300 kr for jeans var verdt det. tok feil»
bra (eieren likte disse): «10 % av alt akkurat nå. det er bare noen få i hver størrelse, så ikke vent» · «944 kr for hettegenseren etter 10 %. ikke vent til størrelsen din er borte» · «slitt med vilje, ser ut som du har hatt den i årevis. 10 % av nå» · «kompisen din kommer til å spørre hvor du fikk den. ta den med 10 % før den er borte» · «10 % på alt, ingen kode. når den er utsolgt, er den utsolgt»

Skriv 5 tekster som er HELT forskjellige fra hverandre (knapphet/FOMO, pris etter 10 %, produktdetalj, kompis/sosialt, ingen kode). Ikke skriv at andre plagg «ser slitt ut» som noe negativt, siden hettegenseren vår er slitt med vilje. Les dem høyt i hodet. Høres en av dem ut som reklame eller som en AI, skriv den om.
Svar KUN med JSON: {"tekster":["...","...","...","...","..."],"kort":"én setning om hva du gikk for"}`;
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 4000, messages: [{ role: "user", content: prompt }] }),
      }).then((x) => x.json());
      const txt = (r.content || []).map((c: any) => c.text || "").join("");
      const m = txt.match(/\{[\s\S]*\}/);
      if (!m) return json({ feil: "Fikk ikke tekster fra Claude: " + (r.error?.message || txt.slice(0, 200) || JSON.stringify(r).slice(0, 300)) }, 500);
      const o = JSON.parse(m[0]);
      const tekster = (o.tekster || []).map((t: string) => String(t).replace(/[#]/g, "").trim().slice(0, 100)).filter(Boolean).slice(0, 5);
      return json({ tekster, kort: o.kort || "" });
    }
    if (hva === "lag_plan") {
      // Smart testplan: ser på hvordan hver testgruppe har gjort det før, tar ut tapere, gir vinnere mer penger og tester noe nytt hver runde.
      const s = await innst();
      const uke = Number(s.test_uke || 10000);
      const BE = Math.round((1 / MARGIN.blandet) * 100) / 100; // null-grense ROAS (blandet, etter 10 % rabatt)
      const LAND: Record<string, { navn: string; id: string }> = { NO: { navn: "Norge", id: "3144096" }, SE: { navn: "Sverige", id: "2661886" }, DK: { navn: "Danmark", id: "2623032" } };
      // Alle gruppene vi kan teste. «fast» = standard, «ny» = nye ting vi prøver etter hvert.
      const POOL: any[] = [
        { navn: "Norge · menn 18–24", land: "NO", alder: ["AGE_18_24"], modus: "MANUAL", hvorfor: "Hovedmålgruppen (54 % av seerne er 18–24).", fast: true },
        { navn: "Norge · menn 25–34", land: "NO", alder: ["AGE_25_34"], modus: "MANUAL", hvorfor: "Eldre kjøpere har ofte mer penger.", fast: true },
        { navn: "Norge · TikTok velger", land: "NO", alder: null, modus: "AUTOMATIC", hvorfor: "TikTok finner selv folk som kjøper.", fast: true },
        { navn: "Norge · kvinner 18–34 (gave)", land: "NO", alder: ["AGE_18_24", "AGE_25_34"], kjonn: "GENDER_FEMALE", modus: "MANUAL", hvorfor: "52 % av følgerne er kvinner. Kjøper de til kjæresten?", fast: true },
        { navn: "Sverige · TikTok velger", land: "SE", alder: null, modus: "AUTOMATIC", hvorfor: "6 % av seerne er i Sverige.", fast: true },
        { navn: "Danmark · TikTok velger", land: "DK", alder: null, modus: "AUTOMATIC", hvorfor: "Naboland, lik smak.", fast: true },
        { navn: "Norge · menn 35–44", land: "NO", alder: ["AGE_35_44"], modus: "MANUAL", hvorfor: "Nytt: eldre menn med god råd. Aldri testet før." },
        { navn: "Norge · alle 18–24", land: "NO", alder: ["AGE_18_24"], kjonn: "GENDER_UNLIMITED", modus: "MANUAL", hvorfor: "Nytt: begge kjønn, unge. Videoer med par kan treffe begge." },
        { navn: "Norge · kvinner 25–34", land: "NO", alder: ["AGE_25_34"], kjonn: "GENDER_FEMALE", modus: "MANUAL", hvorfor: "Nytt: voksne kvinner som kjøper gaver." },
        { navn: "Norge · menn 18–34", land: "NO", alder: ["AGE_18_24", "AGE_25_34"], modus: "MANUAL", hvorfor: "Nytt: bred gruppe med mer rom for TikTok å finne kjøpere." },
      ];
      // 1) Resultater fra tidligere testrunder (per gruppe-navn, hele levetiden).
      const R: Record<string, any> = {};
      const kid = await getKv("test_kampanje");
      if (kid) {
        const [rep, grp] = await Promise.all([
          tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_ADGROUP", dimensions: ["adgroup_id"], metrics: ["adgroup_name", "spend", "complete_payment", "complete_payment_roas"], query_lifetime: true, filtering: [{ field_name: "campaign_ids", filter_type: "IN", filter_value: JSON.stringify([kid]) }], page_size: 200 }).catch(() => ({ list: [] })),
          spGet("/smart_plus/adgroup/get/").catch(() => []),
        ]);
        const gi: Record<string, any> = {}; for (const g of grp) if (g.campaign_id === kid) gi[g.adgroup_id] = g;
        for (const x of rep.list || []) {
          const navn = String(x.metrics.adgroup_name || "").split(" · ").slice(1).join(" · ");
          if (!navn) continue;
          const brukt = Number(x.metrics.spend), roas = Number(x.metrics.complete_payment_roas);
          const o = R[navn] ||= { brukt: 0, verdi: 0, kjop: 0, runder: 0, pa: [] as any[] };
          o.brukt += brukt; o.verdi += brukt * roas; o.kjop += Number(x.metrics.complete_payment); o.runder++;
          const g = gi[x.dimensions.adgroup_id];
          if (g && g.operation_status === "ENABLE") o.pa.push({ id: x.dimensions.adgroup_id, budsjett: Number(g.budget) || 0 });
        }
      }
      // Land-tall fra vanlige kampanjer også (30 dager + all historikk).
      const k30 = (await kampanjer(30)).kampanjer;
      const kn = await kunnskap().catch(() => ({ funn: [] }));
      const landAv = (n: string) => /sverige|sweden/i.test(n) ? "SE" : /danmark|denmark/i.test(n) ? "DK" : /usa/i.test(n) ? "US" : "NO";
      const landRes: Record<string, { brukt: number; fort: number }> = {};
      for (const c of k30) { const l = landAv(c.navn); const o = landRes[l] ||= { brukt: 0, fort: 0 }; o.brukt += c.brukt; o.fort += c.fortjeneste; }
      const dom = (c: any) => {
        const r = R[c.navn];
        if (c.land !== "NO") {
          const lr = landRes[c.land]; const kf = (kn.funn || []).find((f: any) => f.dim === "Land" && f.verdi === LAND[c.land].navn);
          if ((kf && kf.sikkerhet !== "lite data" && kf.per100 < -30) || (lr && lr.brukt >= 1500 && lr.fort < -0.3 * lr.brukt)) return { status: "taper", tekst: `${LAND[c.land].navn} har tapt penger før.` };
        }
        if (!r || r.brukt < 300) return { status: "ny", tekst: r ? `Lite data ennå (${Math.round(r.brukt)} kr brukt).` : "Ikke testet før." };
        const roas = r.verdi / r.brukt, fort = Math.round(r.verdi * MARGIN.blandet - r.brukt);
        const t = `Før: ${Math.round(r.brukt)} kr brukt, ${r.kjop} kjøp, ROAS ${roas.toFixed(1)}, fortjeneste ${fort} kr.`;
        if ((r.brukt >= 450 && r.kjop === 0) || (r.brukt >= 1000 && roas < 0.5 * BE) || (r.brukt >= 1500 && roas < BE)) return { status: "taper", tekst: t };
        if (roas >= BE && r.kjop >= 2) return { status: "vinner", tekst: t, sterk: roas >= BE * 1.4 && r.kjop >= 5 };
        return { status: "usikker", tekst: t };
      };
      const vurdert = POOL.map((c) => ({ ...c, ...dom(c) }));
      const tattUt = vurdert.filter((c) => c.status === "taper");
      const vinnere = vurdert.filter((c) => c.status === "vinner");
      const usikre = vurdert.filter((c) => c.status === "usikker");
      const nyeFaste = vurdert.filter((c) => c.status === "ny" && c.fast);
      const nyeIdeer = vurdert.filter((c) => c.status === "ny" && !c.fast);
      // 2) Velg grupper: vinnere + usikre + faste som ikke er testet, så fyll opp med 1–2 nye ideer. Maks 7.
      // Antall annonser (grupper) velger du i appen (1–3, minst 500 kr/dag hver, se LAERDOMMER 2026-12-03).
      const N = Math.max(1, Math.min(MAKS_GRUPPER, Number(b.antall) || MAKS_GRUPPER, Math.max(1, Math.floor(uke / 7 / MIN_KR_GRUPPE))));
      const nyeValgt = N >= 4 ? nyeIdeer.slice(0, N >= 6 ? 2 : 1) : [];
      const resten = [...vinnere, ...usikre, ...nyeFaste, ...nyeIdeer.slice(nyeValgt.length)];
      const valgt = [...resten.slice(0, N - nyeValgt.length), ...nyeValgt];
      // 3) Budsjett: vinnere får dobbelt (sterke vinnere tre ganger), resten likt. Gamle vinner-grupper som fortsatt går, trekkes fra.
      // Sterke vinnere (ROAS ≥ 1,4 × null-grensen og minst 5 kjøp) flyttes til en egen skaleringskampanje med dobbelt budsjett.
      // Vanlige vinnere fortsetter i testkampanjen.
      const behold: any[] = []; const skaler: any[] = []; let beholdKr = 0;
      for (const c of vinnere) for (const g of (R[c.navn]?.pa || [])) {
        if (c.sterk) skaler.push({ navn: c.navn, id: g.id, budsjett: g.budsjett, nytt: Math.max(300, Math.round(g.budsjett * 2 / 10) * 10), hvorfor: c.tekst });
        else { behold.push({ navn: c.navn, ...g }); beholdKr += g.budsjett; }
      }
      const dagKr = Math.max(Math.round(uke / 7 / 2), Math.round(uke / 7 - beholdKr));
      const vekt = (c: any) => c.status === "vinner" ? (c.sterk ? 3 : 2) : 1;
      const sum = valgt.reduce((a, c) => a + vekt(c), 0) || 1;
      const celler = valgt.map((c) => {
        const budsjett = Number(b.per_gruppe) > 0 ? Math.max(MIN_KR_GRUPPE, Math.round(Number(b.per_gruppe))) : Math.max(MIN_KR_GRUPPE, Math.floor((dagKr * vekt(c)) / sum / 10) * 10);
        const merke = c.status === "vinner" ? "Vinner, får mer penger. " : c.status === "ny" && !c.fast ? "" : c.status === "usikker" ? "Usikker, testes igjen. " : "";
        return { navn: c.navn, land: c.land, alder: c.alder, kjonn: c.kjonn, modus: c.modus, status: c.status, budsjett, lokasjon: LAND[c.land].id, hvorfor: `${merke}${c.tekst} ${c.hvorfor}`.trim() };
      });
      // Tekster og lenker per land: norsk i Norge, svensk i Sverige, dansk i Danmark. Lenken gir riktig språk og valuta.
      const malLenke = b.lenke || (await malAnnonse("1883089971056977"))?.landing_page_url_list?.[0]?.landing_page_url || "https://cesarnoirblix.com/";
      const landene = [...new Set(celler.map((c) => c.land))];
      const tekster_land: Record<string, string[]> = {}; const lenker: Record<string, string> = {};
      for (const l of landene) { lenker[l] = landLenke(malLenke, l); if (l !== "NO") tekster_land[l] = await tekstTilLand(b.tekster || [], l); }
      const stopp = await ikkeISalg();
      const vekk = (b.videoer || []).filter((v: any) => erVariant(v.navn) || viserIkkeISalg(v.navn, stopp));
      const plan = { laget: new Date().toISOString(), tekster_land, lenker, videoer: (b.videoer || []).filter((v: any) => !vekk.includes(v)), fjernet_videoer: vekk.map((v: any) => ({ navn: v.navn, hvorfor: erVariant(v.navn) ? "Laget av TikTok, ikke en av våre videoer" : "Varen er ikke i salg ennå" })), tekst: b.tekst || "", tekster: b.tekster || [], tanker: b.tanker || "", lenke: b.lenke || "", celler, per_dag: celler.reduce((a, c) => a + c.budsjett, 0), uke,
        tatt_ut: tattUt.map((c) => ({ navn: c.navn, hvorfor: c.tekst })), behold, skaler, status: "venter" };
      await setKv("plan", JSON.stringify(plan));
      return json({ plan });
    }
    if (hva === "meta_mal") return json(await metaMal());
    if (hva === "til_meta") {
      // Video fra opplastingen sendes til Meta-annonsekontoen. Meta trenger litt tid før videoen er klar og har et forsidebilde.
      const bucket = b.bucket === "creator-files" ? "creator-files" : "annonse-videoer";
      const { data: s, error } = await db.storage.from(bucket).createSignedUrl(String(b.path), 3600);
      if (error) throw error;
      const navn = String(b.path).replace(/^\d+-/, "").replace(/\.[^.]+$/, "").slice(0, 80);
      const v = await meta(`/${META_KONTO}/advideos`, {}, { file_url: s.signedUrl, name: navn });
      let bilde: string | null = null, klar = false;
      for (let i = 0; i < 25 && !(klar && bilde); i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const inf = await meta(`/${v.id}`, { fields: "status,thumbnails{uri,is_preferred}" }).catch(() => null);
        klar = inf?.status?.video_status === "ready";
        const th = inf?.thumbnails?.data || [];
        bilde = (th.find((t: any) => t.is_preferred) || th[0])?.uri || null;
      }
      if (bucket === "annonse-videoer") await db.storage.from("annonse-videoer").remove([String(b.path)]);
      if (!bilde) throw new Error("Meta ble ikke ferdig med videoen. Prøv igjen om litt.");
      return json({ video_id: String(v.id), bilde, klar });
    }
    if (hva === "meta_lag_plan") {
      // Meta-testplan: egne resultater fra Meta (null-grense 4,9). Maks 3 grupper, minst 500 kr/dag hver.
      const { R } = await metaTestResultater();
      const kn = await metaKunnskap().catch(() => null);
      const vurdert = META_POOL.map((c) => { const d: any = { ...c, ...metaDom(R[c.navn]) }; const p = metaPoeng(c, kn); d.poeng = p.poeng; if (p.tekst) d.tekst = `${d.tekst} ${p.tekst}`.trim();
        // Ikke testet før, men Meta-historikken sier at denne målgruppen gjør klart verre enn snittet: ta den ut.
        if (d.status === "ny" && p.poeng !== null && p.poeng < -25) d.status = "taper"; return d; });
      const tattUt = vurdert.filter((c) => c.status === "taper");
      const vinnere = vurdert.filter((c) => c.status === "vinner");
      const p0 = (c: any) => (c.poeng === null || c.poeng === undefined ? 0 : c.poeng);
      // Usikre først, så nye målgrupper sortert etter hva Meta-historikken sier (best først).
      const rekke = [...vurdert.filter((c) => c.status === "usikker").sort((a, b) => p0(b) - p0(a)), ...vurdert.filter((c) => c.status === "ny").sort((a, b) => p0(b) - p0(a) || (b.fast ? 1 : 0) - (a.fast ? 1 : 0))];
      const behold: any[] = []; for (const c of vinnere) for (const g of (R[c.navn]?.pa || [])) behold.push({ navn: c.navn, ...g });
      const N = Math.max(1, Math.min(MAKS_GRUPPER, Number(b.antall) || MAKS_GRUPPER));
      const perGruppe = Math.max(MIN_KR_GRUPPE, Math.round(Number(b.per_gruppe) || Math.floor(Number((await innst()).test_uke || 0) / 7 / N / 10) * 10));
      const valgt = rekke.slice(0, N);
      const celler = valgt.map((c) => ({ navn: c.navn, land: c.land, alder: c.alder, kjonn: c.kjonn, auto: c.auto, status: c.status, budsjett: perGruppe, hvorfor: `${c.status === "usikker" ? "Usikker, testes igjen. " : ""}${c.tekst} ${c.hvorfor}`.trim() }));
      const mal = await metaMal();
      const lenkeBase = b.lenke || mal.lenke;
      const tekster_land: Record<string, string[]> = {}; const lenker: Record<string, string> = {};
      for (const l of [...new Set(celler.map((c) => c.land))]) { lenker[l] = landLenke(lenkeBase, l); if (l !== "NO") tekster_land[l] = await tekstTilLand(b.tekster || [], l); }
      const stopp = await ikkeISalg();
      const vekk = (b.videoer || []).filter((v: any) => erVariant(v.navn) || viserIkkeISalg(v.navn, stopp));
      const plan = { plattform: "Meta", laget: new Date().toISOString(), videoer: (b.videoer || []).filter((v: any) => !vekk.includes(v)), fjernet_videoer: vekk.map((v: any) => ({ navn: v.navn, hvorfor: erVariant(v.navn) ? "Laget av TikTok, ikke en av våre videoer" : "Varen er ikke i salg ennå" })), tekster: b.tekster || [], tekster_land, lenker, tanker: b.tanker || "", celler, per_dag: celler.reduce((a, c) => a + c.budsjett, 0), behold, tatt_ut: tattUt.map((c) => ({ navn: c.navn, hvorfor: c.tekst })), mal: { side: mal.page_id, instagram: mal.instagram_user_id, piksel: mal.pixel_id, fra: mal.fra }, status: "venter" };
      await setKv("meta_plan", JSON.stringify(plan));
      return json({ plan });
    }
    if (hva === "meta_plan") return json({ plan: JSON.parse((await getKv("meta_plan")) || "null") });
    if (hva === "meta_avvis_plan") { await db.from("annonse_kv").delete().eq("key", "meta_plan"); return json({ ok: true }); }
    if (hva === "meta_godkjenn_plan" || hva === "meta_test_oppsett") {
      // meta_test_oppsett: samme kall med validate_only (Meta sjekker alt, men ingenting lages og ingenting koster).
      const test = hva === "meta_test_oppsett";
      const plan = JSON.parse((await getKv("meta_plan")) || "null") || (test ? { celler: [META_POOL[0]].map((c) => ({ ...c, budsjett: MIN_KR_GRUPPE })), videoer: [], tekster: ["test"], status: "venter" } : null);
      if (!plan || plan.status !== "venter") return json({ feil: "Ingen Meta-plan venter." }, 400);
      if (!test && !plan.fremdrift) { brukBudsjett(plan, b.budsjett); if (!plan.celler.length) return json({ feil: "Alle annonsene er tatt ut av planen." }, 400); }
      const stopp = await ikkeISalg();
      plan.videoer = (plan.videoer || []).filter((v: any) => !erVariant(v.navn) && !viserIkkeISalg(v.navn, stopp));
      if (!plan.videoer.length && !test) return json({ feil: "Planen har ingen videoer (varianter og varer som ikke er i salg er tatt ut)." }, 400);
      const mal = await metaMal();
      const V = test ? { execution_options: '["validate_only"]' } : {};
      const steg: any[] = [];
      // I test: fang feil per steg, så vi ser nøyaktig hva Meta ikke godtar.
      const prov = async (navn: string, f: () => Promise<any>) => { if (!test) return await f(); try { const r = await f(); steg.push({ steg: navn, ok: true }); return r; } catch (e) { steg.push({ steg: navn, ok: false, feil: String((e as Error).message || e) }); return {}; } };
      // Kampanje: salg, budsjett per gruppe (ABO), ingen spesielle kategorier.
      let kid = test ? null : await getKv("meta_test_kampanje");
      if (kid) { const f = await meta(`/${kid}`, { fields: "id,effective_status" }).catch(() => null); if (!f || /DELETED|ARCHIVED/.test(f.effective_status || "")) kid = null; }
      const kamp = { name: "CNB Meta Test (app)", objective: "OUTCOME_SALES", status: "ACTIVE", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false" };
      if (!kid) {
        const r = await prov("kampanje", async () => { try { return await meta(`/${META_KONTO}/campaigns`, {}, { ...kamp, ...V }); } catch (e) { if (!/budget_sharing|Invalid parameter/i.test(String((e as Error).message))) throw e; const { is_adset_budget_sharing_enabled: _x, ...uten } = kamp; return await meta(`/${META_KONTO}/campaigns`, {}, { ...uten, ...V }); } });
        if (!test) { kid = String(r.id); await setKv("meta_test_kampanje", kid); }
      }
      // I test bruker vi en kampanje som finnes, bare for å la Meta sjekke gruppene og annonsene.
      if (test) { const cs = (await meta(`/${META_KONTO}/campaigns`, { fields: "id,name,objective,daily_budget,lifetime_budget", limit: "100" })).data || []; const c0 = cs.find((c: any) => c.objective === "OUTCOME_SALES" && !c.daily_budget && !c.lifetime_budget); kid = c0?.id || null; steg.push({ steg: "testkampanje for gruppene", ok: !!kid, feil: kid ? undefined : "Fant ingen salgskampanje med budsjett per gruppe å teste mot", navn: c0?.name }); }
      // Kan fortsette der den stoppet: Supabase stopper et kall etter ca. 150 sek, så vi lagrer fremdrift etter hver annonse
      // og gjenbruker grupper og annonser som allerede finnes (samme navn, laget siste 6 timer). Appen kaller igjen til alt er ferdig.
      const t0 = Date.now();
      const dato = plan.fremdrift?.dato || new Date().toISOString().slice(0, 10);
      if (!test) plan.fremdrift ||= { dato, celler: {} };
      const finnes: Record<string, any> = {};
      if (!test) for (const a of ((await meta(`/${kid}/adsets`, { fields: "id,name,created_time", limit: "200" })).data || [])) {
        if (Date.now() - Date.parse(a.created_time) < 6 * 3600e3) finnes[String(a.name).split(" · ").slice(1).join(" · ")] = a;
      }
      const laget: any[] = [];
      let tl = 0, fortsett = false;
      // EU-land (Sverige, Danmark) krever at annonsen sier hvem som annonserer og betaler (DSA). Vi bruker navnet på Facebook-siden.
      const EU = ["SE", "DK", "FI", "DE"];
      let sideNavn = "";
      if (plan.celler.some((c: any) => EU.includes(c.land))) sideNavn = String((await meta(`/${mal.page_id}`, { fields: "name" }).catch(() => ({}))).name || "Cesar Noir Blix");
      for (const c of plan.celler) {
        if (fortsett) break;
        const fr = test ? null : (plan.fremdrift.celler[c.navn] ||= { adset_id: finnes[c.navn]?.id || null, annonser: {} });
        const gruppe = { name: `${dato} · ${c.navn}`, campaign_id: String(kid), daily_budget: String(Math.round(c.budsjett * 100)), billing_event: "IMPRESSIONS", optimization_goal: "OFFSITE_CONVERSIONS", bid_strategy: "LOWEST_COST_WITHOUT_CAP", promoted_object: JSON.stringify({ pixel_id: mal.pixel_id, custom_event_type: "PURCHASE" }), targeting: JSON.stringify(metaTargeting(c)), status: "ACTIVE", ...(EU.includes(c.land) ? { dsa_beneficiary: sideNavn, dsa_payor: sideNavn } : {}) };
        if (fr && !fr.adset_id) { const g = await meta(`/${META_KONTO}/adsets`, {}, gruppe); fr.adset_id = String(g.id); await setKv("meta_plan", JSON.stringify(plan)); }
        if (test) await prov(`gruppe ${c.navn}`, () => meta(`/${META_KONTO}/adsets`, {}, { ...gruppe, ...V }));
        const gid = test ? null : String(fr.adset_id);
        if (fr && !Object.keys(fr.annonser).length) for (const a of ((await meta(`/${gid}/ads`, { fields: "id,name", limit: "100" })).data || [])) { const pre = `${dato} · ${c.navn} · `; if (String(a.name).startsWith(pre)) fr.annonser[String(a.name).slice(pre.length)] = a.id; }
        const tekster = (plan.tekster_land && plan.tekster_land[c.land]) || plan.tekster || [];
        const lenke = (plan.lenker && plan.lenker[c.land]) || landLenke(mal.lenke, c.land);
        const videoer = test ? [{ video_id: null, bilde: null, navn: "test" }] : plan.videoer;
        for (const v of videoer) {
          const tekst = String(tekster.length ? tekster[tl++ % tekster.length] : "").slice(0, 300);
          const vNavn = String(v.navn).slice(0, 60);
          if (fr && fr.annonser[vNavn]) continue; // finnes allerede
          if (!test && Date.now() - t0 > 100e3) { fortsett = true; break; }
          const story: any = { page_id: mal.page_id, video_data: { video_id: v.video_id, image_url: v.bilde, message: tekst, call_to_action: { type: "SHOP_NOW", value: { link: lenke } } } };
          if (mal.instagram_user_id) story.instagram_user_id = mal.instagram_user_id;
          if (test) {
            // Sjekk bare at formatet godtas (uten ekte video): bruk en video som finnes i kontoen.
            const vid = (await meta(`/${META_KONTO}/advideos`, { fields: "id,picture", limit: "1" })).data?.[0];
            if (!vid) { steg.push({ steg: "annonse", ok: false, feil: "Ingen video i Meta-kontoen å teste med" }); continue; }
            story.video_data.video_id = vid.id; story.video_data.image_url = vid.picture;
          }
          const kr = await prov(`annonse ${String(v.navn).slice(0, 40)}`, () => metaKreativ({ name: `${dato} · ${String(v.navn).slice(0, 60)}`, object_story_spec: JSON.stringify(story) }, V));
          if (test) continue;
          const ad = await meta(`/${META_KONTO}/ads`, {}, { name: `${dato} · ${c.navn} · ${vNavn}`, adset_id: gid!, creative: JSON.stringify({ creative_id: kr.id }), status: "ACTIVE" });
          fr!.annonser[vNavn] = String(ad.id); await setKv("meta_plan", JSON.stringify(plan));
        }
        if (fr && !fortsett) laget.push({ celle: c.navn, adset_id: gid, annonser: Object.values(fr.annonser) });
      }
      if (fortsett) { await setKv("meta_plan", JSON.stringify(plan)); return json({ ok: true, fortsett: true, ferdige: Object.values(plan.fremdrift.celler).reduce((a: number, f: any) => a + Object.keys(f.annonser).length, 0), totalt: plan.celler.length * plan.videoer.length }); }
      if (test) return json({ ok: true, test: true, steg, mal });
      // Gamle Meta-testgrupper som ikke er vinnere, settes på pause (nye videoer tar over).
      const holdes = new Set((plan.behold || []).map((g: any) => String(g.id)));
      const nye = new Set(laget.map((x) => x.adset_id));
      const gamle = ((await meta(`/${kid}/adsets`, { fields: "id,effective_status", limit: "200" })).data || []).filter((s: any) => s.effective_status === "ACTIVE" && !nye.has(s.id) && !holdes.has(s.id)).map((s: any) => s.id);
      for (const id of gamle) await meta(`/${id}`, {}, { status: "PAUSED" });
      if (gamle.length) await logg("Gamle Meta-testgrupper satt på pause", { antall: gamle.length, plattform: "Meta", av: "ny Meta-plan godkjent" });
      plan.status = "godkjent"; plan.godkjent = new Date().toISOString(); plan.laget_i = laget; plan.kampanje = kid;
      await setKv("meta_plan", JSON.stringify(plan));
      await logg("Meta-plan godkjent", { navn: `${laget.length} grupper, ${plan.videoer.length} videoer`, celler: laget.map((x) => x.celle), plattform: "Meta", av: "knapp i appen" });
      return json({ ok: true, laget });
    }
    if (hva === "plan") return json({ plan: JSON.parse((await getKv("plan")) || "null") });
    if (hva === "avvis_plan") { await db.from("annonse_kv").delete().eq("key", "plan"); return json({ ok: true }); }
    if (hva === "godkjenn_plan") {
      const plan = JSON.parse((await getKv("plan")) || "null");
      if (!plan || plan.status !== "venter") return json({ feil: "Ingen plan venter." }, 400);
      brukBudsjett(plan, b.budsjett);
      if (!plan.celler.length) return json({ feil: "Alle annonsene er tatt ut av planen." }, 400);
      const stopp = await ikkeISalg();
      plan.videoer = (plan.videoer || []).filter((v: any) => !erVariant(v.navn) && !viserIkkeISalg(v.navn, stopp));
      if (!plan.videoer.length) return json({ feil: "Planen har ingen videoer (TikTok-varianter og varer som ikke er i salg er tatt ut)." }, 400);
      const rid = () => String(Date.now()) + String(Math.floor(Math.random() * 1e5)).padStart(5, "0");
      // Mal: den beste annonsegruppen/annonsen som kjører nå (samme piksel, katalog, identitet og tekst).
      const malGid = String(b.mal || "1883089971056977");
      const mg = (await tt("/smart_plus/adgroup/get/", { advertiser_id: ADV, filtering: { adgroup_ids: [malGid] } })).list?.[0];
      const ma = await malAnnonse(malGid);
      if (!mg || !ma) return json({ feil: "Fant ikke mal-gruppen." }, 400);
      let kid = await getKv("test_kampanje");
      if (kid) { const finnes = (await spGet("/smart_plus/campaign/get/")).find((c: any) => c.campaign_id === kid); if (!finnes) kid = null; }
      if (!kid) {
        const r = await tt("/smart_plus/campaign/create/", null, { advertiser_id: ADV, request_id: rid(), objective_type: "WEB_CONVERSIONS", sales_destination: "WEBSITE", campaign_name: "CNB Test (autopilot)", budget_optimize_on: false, budget_mode: "BUDGET_MODE_INFINITE", smart_plus_adgroup_mode: "MULTIPLE", operation_status: "ENABLE" });
        kid = String(r.campaign_id); await setKv("test_kampanje", kid);
      }
      const skip = new Set(["adgroup_id", "adgroup_name", "campaign_id", "campaign_name", "create_time", "modify_time", "secondary_status", "operation_status", "budget", "schedule_start_time", "schedule_end_time", "min_budget", "advertiser_id"]);
      const base: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(mg)) if (!skip.has(k) && !/^(catalog|product_|shopping|store_|placement)/.test(k)) base[k] = v; utenMalpris(base); utenAutoInnhold(base);
      const dato = new Date().toISOString().slice(0, 10);
      const laget: any[] = [];
      for (const c of plan.celler) {
        const ts: any = { ...(mg.targeting_spec || {}), location_ids: [c.lokasjon], gender: c.kjonn || "GENDER_MALE" };
        if (c.modus === "MANUAL") ts.age_groups = c.alder; else delete ts.age_groups;
        const g = await tt("/smart_plus/adgroup/create/", null, rens({ ...base, advertiser_id: ADV, request_id: rid(), campaign_id: kid, adgroup_name: `${dato} · ${c.navn}`, operation_status: "ENABLE", budget_mode: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET", budget: c.budsjett, schedule_type: "SCHEDULE_FROM_NOW", schedule_start_time: new Date(Date.now() + 5 * 60e3).toISOString().slice(0, 19).replace("T", " "), placement_type: "PLACEMENT_TYPE_NORMAL", placements: ["PLACEMENT_TIKTOK"], targeting_optimization_mode: c.modus, suggestion_audience_enabled: c.modus === "AUTOMATIC" ? false : undefined, targeting_spec: ts }));
        const gid = String(g.adgroup_id);
        const id0 = ma.creative_list?.[0]?.creative_info || {};
        const ident: any = { identity_id: ma.ad_configuration?.identity_id || id0.identity_id, identity_type: ma.ad_configuration?.identity_type || id0.identity_type };
        const creative_list = plan.videoer.map((v: any) => ({ creative_info: rens({ ad_format: "SINGLE_VIDEO", material_name: String(v.navn || "CNB video").slice(0, 200), video_info: { video_id: v.video_id }, image_info: v.image_id ? [{ web_uri: v.image_id }] : undefined, ...ident }) }));
        const ad = await tt("/smart_plus/ad/create/", null, rens({ advertiser_id: ADV, adgroup_id: gid, operation_status: "ENABLE", ad_name: `${dato} · ${c.navn}`, creative_list, ad_text_list: (() => { const tl = (plan.tekster_land && plan.tekster_land[c.land]) || plan.tekster; return (tl && tl.length) ? tl.map((t: string) => ({ ad_text: t.slice(0, 100) })) : plan.tekst ? [{ ad_text: plan.tekst.slice(0, 100) }] : ma.ad_text_list; })(), landing_page_url_list: [{ landing_page_url: (plan.lenker && plan.lenker[c.land]) || landLenke(plan.lenke || ma.landing_page_url_list?.[0]?.landing_page_url, c.land) }], ad_configuration: (() => { const cfg: any = { ...(ma.ad_configuration || {}) }; for (const k of Object.keys(cfg)) if (/^(product|catalog|shopping|promo)/.test(k)) delete cfg[k]; return utenAutoInnhold(cfg); })() }));
        laget.push({ celle: c.navn, adgroup_id: gid, ad_id: String(ad.smart_plus_ad_id || "") });
      }
      // Sterke vinnere kopieres til skaleringskampanjen (samme målgruppe, videoer og tekster, dobbelt budsjett).
      // Originalen i testkampanjen skrus av under, så vi ikke betaler to ganger for samme målgruppe.
      const skalert: any[] = [];
      if ((plan.skaler || []).length) {
        let sid = await getKv("skaler_kampanje");
        if (sid && !(await spGet("/smart_plus/campaign/get/")).find((c: any) => c.campaign_id === sid)) sid = null;
        if (!sid) {
          const r = await tt("/smart_plus/campaign/create/", null, { advertiser_id: ADV, request_id: rid(), objective_type: "WEB_CONVERSIONS", sales_destination: "WEBSITE", campaign_name: "CNB Skalering (autopilot)", budget_optimize_on: false, budget_mode: "BUDGET_MODE_INFINITE", smart_plus_adgroup_mode: "MULTIPLE", operation_status: "ENABLE" });
          sid = String(r.campaign_id); await setKv("skaler_kampanje", sid);
        }
        for (const s of plan.skaler) {
          try {
            const og = (await tt("/smart_plus/adgroup/get/", { advertiser_id: ADV, filtering: { adgroup_ids: [String(s.id)] } })).list?.[0];
            const oa = (await tt("/smart_plus/ad/get/", { advertiser_id: ADV, page_size: 20, filtering: { adgroup_ids: [String(s.id)] } })).list?.[0];
            if (!og || !oa) continue;
            const kb: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(og)) if (!skip.has(k) && v !== null && v !== "") kb[k] = v; utenMalpris(kb); utenAutoInnhold(kb);
            const ng = await tt("/smart_plus/adgroup/create/", null, rens({ ...kb, advertiser_id: ADV, request_id: rid(), campaign_id: sid, adgroup_name: `${dato} · ${s.navn}`, operation_status: "ENABLE", budget_mode: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET", budget: s.nytt, schedule_type: "SCHEDULE_FROM_NOW", schedule_start_time: new Date(Date.now() + 5 * 60e3).toISOString().slice(0, 19).replace("T", " "), targeting_spec: og.targeting_spec }));
            const ngid = String(ng.adgroup_id);
            const cl = (oa.creative_list || []).filter((x: any) => !erVariant(x.creative_info?.material_name) && !viserIkkeISalg(x.creative_info?.material_name, stopp)).map((x: any) => ({ creative_info: Object.fromEntries(Object.entries(x.creative_info || {}).filter(([k]) => !/^(ad_material_id|material_id|creative_id)$/.test(k))) }));
            await tt("/smart_plus/ad/create/", null, rens({ advertiser_id: ADV, adgroup_id: ngid, operation_status: "ENABLE", ad_name: `${dato} · ${s.navn} (skalering)`, creative_list: cl, ad_text_list: oa.ad_text_list, landing_page_url_list: oa.landing_page_url_list, ad_configuration: utenAutoInnhold({ ...(oa.ad_configuration || {}) }) }));
            skalert.push({ navn: s.navn, fra: String(s.id), til: ngid, budsjett: s.nytt });
          } catch (e) { await logg("Skalering feilet", { navn: s.navn, feil: String((e as Error).message || e).slice(0, 200) }); }
        }
        for (const s of plan.skaler) if (!skalert.find((x) => x.fra === String(s.id))) (plan.behold ||= []).push({ navn: s.navn, id: s.id, budsjett: s.budsjett }); // feilet: la originalen gå videre
        if (skalert.length) await logg("Vinnere flyttet til skalering", { antall: skalert.length, navn: skalert.map((x) => x.navn), av: "ny testplan godkjent" });
      }
      // Gamle testgrupper som ikke er vinnere, skrus av (nye videoer tar over). Vinnere fortsetter.
      const holdes = new Set((plan.behold || []).map((g: any) => String(g.id)));
      const nye = new Set(laget.map((x) => x.adgroup_id));
      const gamle = (await spGet("/smart_plus/adgroup/get/")).filter((g: any) => g.campaign_id === kid && g.operation_status === "ENABLE" && !nye.has(String(g.adgroup_id)) && !holdes.has(String(g.adgroup_id))).map((g: any) => String(g.adgroup_id));
      if (gamle.length) { await tt("/smart_plus/adgroup/status/update/", null, { advertiser_id: ADV, adgroup_ids: gamle, operation_status: "DISABLE" }); await logg("Gamle testgrupper skrudd av", { antall: gamle.length, av: "ny testplan godkjent" }); }
      // Sjekk i TikTok etter publisering at bare våre egne videoer ligger i de nye annonsene.
      const sjekk: any[] = [];
      for (const x of laget) {
        try {
          const a = (await tt("/smart_plus/ad/get/", { advertiser_id: ADV, page_size: 20, filtering: { adgroup_ids: [x.adgroup_id] } })).list || [];
          const navn = a.flatMap((ad: any) => (ad.creative_list || []).map((c: any) => c.creative_info?.material_name || ""));
          const feil = navn.filter((n: string) => erVariant(n) || viserIkkeISalg(n, stopp));
          sjekk.push({ celle: x.celle, videoer: navn.length, feil });
        } catch (e) { sjekk.push({ celle: x.celle, feil: [`Fikk ikke sjekket: ${String((e as Error).message || e).slice(0, 120)}`] }); }
      }
      const galt = sjekk.filter((x) => x.feil.length);
      if (galt.length) await logg("Feil videoer i nye annonser", { grupper: galt });
      plan.sjekk = sjekk;
      plan.status = "godkjent"; plan.godkjent = new Date().toISOString(); plan.laget_i = laget; plan.kampanje = kid; plan.skalert = skalert;
      await setKv("plan", JSON.stringify(plan));
      const hist = JSON.parse((await getKv("tester")) || "[]"); hist.unshift({ dato, celler: laget, videoer: plan.videoer.map((v: any) => v.navn) }); await setKv("tester", JSON.stringify(hist.slice(0, 30)));
      await logg("Testplan godkjent", { navn: `${laget.length} tester, ${plan.videoer.length} videoer`, celler: laget.map((x) => x.celle), av: "knapp i appen" });
      return json({ ok: true, laget, sjekk });
    }
    if (hva === "tester") {
      const kid = await getKv("test_kampanje");
      if (!kid) return json({ celler: [] });
      const [rep, grp] = await Promise.all([
        tt("/report/integrated/get/", { advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_ADGROUP", dimensions: ["adgroup_id"], metrics: ["adgroup_name", "spend", "complete_payment", "complete_payment_roas", "ctr"], start_date: dag(13), end_date: dag(0), filtering: [{ field_name: "campaign_ids", filter_type: "IN", filter_value: JSON.stringify([kid]) }], page_size: 200 }),
        spGet("/smart_plus/adgroup/get/"),
      ]);
      const st: Record<string, string> = {}; for (const g of grp) if (g.campaign_id === kid) st[g.adgroup_id] = g.operation_status;
      return json({ celler: (rep.list || []).map((x: any) => ({ id: x.dimensions.adgroup_id, navn: x.metrics.adgroup_name, pa: st[x.dimensions.adgroup_id] === "ENABLE", brukt: Number(x.metrics.spend), kjop: Number(x.metrics.complete_payment), roas: Number(x.metrics.complete_payment_roas), fortjeneste: Math.round(Number(x.metrics.spend) * Number(x.metrics.complete_payment_roas) * MARGIN.blandet - Number(x.metrics.spend)) })) });
    }
    if (hva === "lagre_organisk") {
      const rader = (b.rader || []).filter((r: any) => r && r.id).map((r: any) => ({ id: String(r.id), dato: r.dato || null, views: Number(r.views) || 0, hold_2s: r.hold_2s == null ? null : Number(r.hold_2s), data: r, oppdatert: new Date().toISOString() }));
      for (let i = 0; i < rader.length; i += 200) await db.from("annonse_organisk").upsert(rader.slice(i, i + 200), { onConflict: "id" });
      if (b.laget) await setKv("organisk_sist", String(b.laget));
      return json({ ok: true, rader: rader.length });
    }
    if (hva === "organisk_sist") return json({ laget: await getKv("organisk_sist") });
    if (hva === "lagre_publikum") {
      const p = { dato: dag(0), ...b.publikum };
      await setKv("publikum", JSON.stringify(p));
      const h = JSON.parse((await getKv("publikum_historikk")) || "[]"); if (!h.length || h[0].dato !== p.dato) h.unshift(p); else h[0] = p; await setKv("publikum_historikk", JSON.stringify(h.slice(0, 104)));
      return json({ ok: true });
    }
    if (hva === "kunnskap") return json({ ...(await kunnskap()), organisk: await organiskKunnskap().catch(() => null), laerdommer: await laerdommer(), meta: Deno.env.get("META_TOKEN") ? await metaKunnskap(!!b.ny).catch((e) => ({ feil: String((e as Error).message || e) })) : null });
    if (hva === "laerdommer") return json({ laerdommer: await laerdommer(b.plattform ? String(b.plattform) : undefined) });
    if (hva === "ikke_i_salg") {
      if (Array.isArray(b.liste)) await setKv("ikke_i_salg", JSON.stringify(b.liste.map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 50)));
      return json({ liste: await ikkeISalg() });
    }
    if (hva === "ny_laerdom") {
      const pl = String(b.plattform || ""); if (!["tiktok", "meta", "alle"].includes(pl) || !b.feil || !b.regel) return json({ feil: "Trenger plattform (tiktok/meta/alle), feil og regel" }, 400);
      const egne = JSON.parse((await getKv("laerdommer")) || "[]"); egne.unshift({ dato: dag(0), plattform: pl, feil: String(b.feil).slice(0, 300), regel: String(b.regel).slice(0, 300) });
      await setKv("laerdommer", JSON.stringify(egne.slice(0, 200))); await logg("Ny lærdom", { plattform: pl, feil: b.feil });
      return json({ ok: true });
    }
    if (hva === "hent_historikk") {
      // Fyll databasen bakover, 30 dager per kall.
      const slutt = Number(b.fra_dager || 30), start = Math.max(slutt - 29, 1);
      const n = await snapshot(dag(slutt), dag(start));
      return json({ ok: true, rader: n, fra: dag(slutt), til: dag(start) });
    }
    if (hva === "liste") {
      if (b.lagre) await setKv("mandagsliste", JSON.stringify({ laget: new Date().toISOString(), ...b.lagre }));
      return json({ liste: JSON.parse((await getKv("mandagsliste")) || "null") });
    }
    if (hva === "creator_videoer") {
      const { data: v } = await db.from("videos").select("id,url,status,creator_id,created_at,creators(name,handle)").order("created_at", { ascending: false }).limit(100);
      const { data: filer } = await db.storage.from("creator-files").list("", { limit: 100 });
      const alle: any[] = [];
      for (const mappe of filer || []) {
        const { data: f } = await db.storage.from("creator-files").list(mappe.name, { limit: 100 });
        for (const x of f || []) if (/\.(mp4|mov|webm|m4v)$/i.test(x.name)) alle.push({ path: `${mappe.name}/${x.name}`, creator_id: mappe.name, laget: x.created_at, mb: Math.round((x.metadata?.size || 0) / 1e6) });
      }
      const navn: Record<string, string> = {};
      for (const x of v || []) if (x.creators) navn[x.creator_id] = (x.creators as any).name || (x.creators as any).handle;
      return json({ filer: alle.map((x) => ({ ...x, creator: navn[x.creator_id] || "Creator" })) });
    }

    if (hva === "grupper") {
      const [grp, kamp] = await Promise.all([spGet("/smart_plus/adgroup/get/"), spGet("/smart_plus/campaign/get/")]);
      const cn: Record<string, string> = {};
      for (const c of kamp) cn[c.campaign_id] = c.campaign_name;
      return json({ grupper: grp.map((x: any) => ({ id: x.adgroup_id, navn: x.adgroup_name, kampanje: cn[x.campaign_id] || "", pa: x.operation_status === "ENABLE", laget: x.create_time })) });
    }
    if (hva === "mal") {
      const a = await malAnnonse(String(b.adgroup_id));
      if (!a) return json({ feil: "Fant ingen annonse i den gruppen å kopiere oppsettet fra." }, 400);
      return json({ tekst: a.ad_text_list?.[0]?.ad_text || "", lenke: a.landing_page_url_list?.[0]?.landing_page_url || "" });
    }
    if (hva === "opplasting") {
      const path = `${Date.now()}-${String(b.navn || "video.mp4").replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const { data, error } = await db.storage.from("annonse-videoer").createSignedUploadUrl(path);
      if (error) throw error;
      return json({ path, url: data.signedUrl });
    }
    if (hva === "til_tiktok") {
      const bucket = b.bucket === "creator-files" ? "creator-files" : "annonse-videoer";
      const { data: s, error } = await db.storage.from(bucket).createSignedUrl(String(b.path), 3600);
      if (error) throw error;
      // Samme video lastet opp før? TikTok nekter duplikater, så vi bruker den vi har fra før.
      const base = String(b.path).replace(/^\d+-/, "").replace(/\.[^.]+$/, "");
      const kjente = JSON.parse((await getKv("videoer_lastet")) || "{}");
      let v: any = null;
      try { v = await tt("/file/video/ad/upload/", null, { advertiser_id: ADV, upload_type: "UPLOAD_BY_URL", video_url: s.signedUrl, file_name: `${base.slice(0, 60)}-${Date.now().toString(36)}`, auto_bind_enabled: true, flaw_detect: true, auto_fix_enabled: true }); }
      catch (e) {
        if (!/40911|Duplicate/i.test(String((e as Error).message))) throw e;
        if (kjente[base]) { if (bucket === "annonse-videoer") await db.storage.from("annonse-videoer").remove([String(b.path)]); return json({ ...kjente[base], gjenbrukt: true }); }
        throw new Error("Denne videoen ligger allerede i TikTok fra før. Gi filen et nytt navn eller velg en annen video.");
      }
      const vid = (Array.isArray(v) ? v[0] : v).video_id;
      let cover = null;
      for (let i = 0; i < 10 && !cover; i++) {
        const inf = await tt("/file/video/ad/info/", { advertiser_id: ADV, video_ids: [vid] });
        cover = inf.list?.[0]?.video_cover_url || null;
        if (!cover) await new Promise((r) => setTimeout(r, 2000));
      }
      let image_id = null;
      if (cover) {
        try { const im = await tt("/file/image/ad/upload/", null, { advertiser_id: ADV, upload_type: "UPLOAD_BY_URL", image_url: cover, file_name: "cover-" + vid + "-" + Date.now().toString(36) }); image_id = im.image_id; }
        catch (e) { if (!/40911|Duplicate/i.test(String((e as Error).message))) throw e; image_id = kjente[base]?.image_id || null; }
      }
      kjente[base] = { video_id: vid, image_id }; await setKv("videoer_lastet", JSON.stringify(kjente));
      if (bucket === "annonse-videoer") await db.storage.from("annonse-videoer").remove([String(b.path)]);
      return json({ video_id: vid, image_id });
    }
    if (hva === "lag_annonser") {
      const gid = String(b.adgroup_id);
      const a = await malAnnonse(gid);
      if (!a) return json({ feil: "Fant ingen annonse i gruppen å kopiere oppsettet fra." }, 400);
      const id0 = a.creative_list?.[0]?.creative_info || {};
      const ident = { identity_id: a.ad_configuration?.identity_id || id0.identity_id, identity_type: a.ad_configuration?.identity_type || id0.identity_type };
      if (id0.identity_authorized_bc_id) (ident as any).identity_authorized_bc_id = id0.identity_authorized_bc_id;
      const creative_list = (b.videoer || []).map((v: any) => ({ creative_info: rens({
        ad_format: "SINGLE_VIDEO", material_name: String(v.navn || "CNB video").slice(0, 200),
        video_info: { video_id: v.video_id }, image_info: v.image_id ? [{ web_uri: v.image_id }] : undefined, ...ident,
      }) }));
      const tekster = b.tekst ? [{ ad_text: String(b.tekst).slice(0, 100) }] : (a.ad_text_list || []);
      const body = rens({
        advertiser_id: ADV, adgroup_id: gid, operation_status: "DISABLE",
        ad_name: `CNB ${new Date().toISOString().slice(0, 10)} (${creative_list.length} videoer)`,
        creative_list, ad_text_list: tekster,
        landing_page_url_list: b.lenke ? [{ landing_page_url: b.lenke }] : a.landing_page_url_list,
        ad_configuration: a.ad_configuration,
      });
      const r = await tt("/smart_plus/ad/create/", null, body);
      const nyId = String(r.smart_plus_ad_id || r.ad_id || "");
      const gamle = JSON.parse((await getKv("utkast")) || "[]");
      if (nyId) await setKv("utkast", JSON.stringify(gamle.concat([{ id: nyId, gruppe: gid, laget: new Date().toISOString() }])));
      await logg("Utkast laget", { antall: creative_list.length, gruppe: gid, av: "knapp i appen" });
      return json({ ok: true, ad_ids: nyId ? [nyId] : [], videoer: creative_list.length });
    }
    if (hva === "utkast") {
      const u = JSON.parse((await getKv("utkast")) || "[]");
      if (!u.length) return json({ utkast: [] });
      const d = await tt("/smart_plus/ad/get/", { advertiser_id: ADV, page_size: 100, filtering: { smart_plus_ad_ids: u.map((x: any) => x.id) } });
      const liste = (d.list || []).filter((x: any) => x.operation_status === "DISABLE").map((x: any) => ({ id: x.smart_plus_ad_id, navn: x.ad_name, gruppe: `${x.campaign_name} / ${x.adgroup_name}`, videoer: (x.creative_list || []).length }));
      await setKv("utkast", JSON.stringify(u.filter((x: any) => liste.some((l: any) => l.id === x.id))));
      return json({ utkast: liste });
    }
    if (hva === "publiser") {
      const ids = (b.ad_ids || []).map(String).slice(0, 20);
      if (!ids.length) return json({ feil: "Ingen annonser valgt" }, 400);
      await tt("/smart_plus/ad/status/update/", null, { advertiser_id: ADV, smart_plus_ad_ids: ids, operation_status: "ENABLE" });
      await logg("Publisert", { antall: ids.length, av: "knapp i appen" });
      return json({ ok: true });
    }
    if (hva === "logg") {
      const { data } = await db.from("annonse_logg").select("tid,hva,detaljer").order("tid", { ascending: false }).limit(50);
      return json({ logg: data || [] });
    }
    return json({ feil: "Ukjent handling" }, 400);
  } catch (e) {
    return json({ feil: String((e as Error).message || e) }, 500);
  }
});
