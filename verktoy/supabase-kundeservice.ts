// Supabase Edge Function «kundeservice» for siden cesarnoirblix.com/kundeservice (Linn).
// Leser kundeservice-mailen (Gmail API), finner ordren i Shopify, sorterer saken og skriver et svarutkast.
// Linn leser over og trykker Send selv. Funksjonen sender ALDRI noe til kunder på egen hånd.
//
// Oppsett i Supabase (Edge Functions → kundeservice): «Verify JWT» AV.
// Secrets: KS_HASH (passordkoden til siden), GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
// Brukes fra før: SHOPIFY_SHOP, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET, ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// Lagrer alt i tabellen annonse_kv (nøkler som starter med «ks_»).
import { createClient } from "npm:@supabase/supabase-js@2";

const APP = "https://cesarnoirblix.com/kundeservice";
const SELF = (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "") + "/functions/v1/kundeservice";
const MALER_URL = "https://cesarandrekristiansen.github.io/cnb-labs/kundeservice/maler.json";
const ADRESSE = "kundeservice@cesarnoirblix.com";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const MODELL = "claude-sonnet-5-5";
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
const getJson = async (k: string, d: any) => { try { return JSON.parse((await getKv(k)) || "null") ?? d; } catch { return d; } };

// ---------- typer saker ----------
type ArkRad = { rad: number; dato: string; type: string; ordre: string; produkt: string; aarsak: string; status: string; losning: string; fulgtOpp: string; returpakke: string; kommentar: string; kundeservice: string; cnb: string };
type Melding = { id: string; fra: "kunde" | "oss"; navn: string; tid: number; tekst: string; msgId?: string };
type Sak = {
  id: string; kunde: string; epost: string; emne: string; type: string; status: "ny" | "pågår" | "ferdig";
  meldinger: Melding[]; notater: string[]; utkast: string; mal: string; aarsak: string | null;
  ordre: any; historyId: string; opprettet: number; oppdatert: number; forsteSvar: number | null; ikkeSvar?: boolean; skjult?: boolean; sjekket?: number; endret?: number; ark?: ArkRad; arkStatus?: string; chat?: { fra: "linn" | "ai"; tekst: string; tid: number }[];
};
const SIGNATUR = "Med vennlig hilsen/ Best regards,\n\nCesar Noir Blix\nKundeservice\nkundeservice@cesarnoirblix.com";
const LOGO = "https://cesarnoirblix.com/cdn/shop/files/CNB_Logo_Sort_12e3ecc7-9f11-482f-b829-18d1738523c6.jpg?v=1787760087&width=160";
const TYPER = ["retur", "bytte", "pakke", "skadet", "rabatt", "bestilling", "foer_kjop", "annet"];

// ---------- Google / Gmail ----------
async function googleToken() {
  const g = await getJson("ks_google", null);
  if (!g?.refresh) throw new Error("Kundeservice-mailen er ikke koblet til");
  if (g.access && g.utloper > Date.now() + 60e3) return g.access as string;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: Deno.env.get("GOOGLE_CLIENT_ID")!, client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET")!, refresh_token: g.refresh, grant_type: "refresh_token" }),
  }).then((x) => x.json());
  if (!r.access_token) throw new Error("Google-innloggingen har gått ut. Koble til mailen på nytt.");
  await setKv("ks_google", JSON.stringify({ ...g, access: r.access_token, utloper: Date.now() + (r.expires_in || 3000) * 1000 }));
  return r.access_token as string;
}
async function gmail(path: string, init?: RequestInit) {
  const t = await googleToken();
  const r = await fetch(GMAIL + path, { ...init, headers: { authorization: "Bearer " + t, "content-type": "application/json", ...(init?.headers || {}) } });
  const j = await r.json();
  if (!r.ok) throw new Error("Gmail: " + (j.error?.message || r.status));
  return j;
}
const b64dec = (s: string) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};
const b64enc = (s: string) => {
  const bytes = new TextEncoder().encode(s); let bin = ""; bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
};
const header = (m: any, n: string) => (m.payload?.headers || []).find((h: any) => h.name.toLowerCase() === n.toLowerCase())?.value || "";
function tekstFra(p: any): string {
  if (!p) return "";
  if (p.mimeType === "text/plain" && p.body?.data) return b64dec(p.body.data);
  for (const c of p.parts || []) { const t = tekstFra(c); if (t) return t; }
  if (p.mimeType === "text/html" && p.body?.data) return b64dec(p.body.data).replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  for (const c of p.parts || []) { if (c.mimeType === "text/html" && c.body?.data) return tekstFra({ ...c }); }
  return "";
}
// Fjerner sitat av tidligere mailer («Den 2. des. skrev …», linjer med >).
function rens(t: string) {
  const linjer = t.replace(/\r/g, "").split("\n");
  const ut: string[] = [];
  for (const l of linjer) {
    if (/^(On|Den|På|Am|Le) .+(wrote|skrev|schrieb|a écrit):?\s*$/i.test(l.trim()) || /^-{2,}\s*(Original|Opprinnelig)/i.test(l.trim()) || /^(From|Fra):\s.+@/i.test(l.trim())) break;
    if (l.startsWith(">")) continue;
    ut.push(l);
  }
  return ut.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 6000);
}
const epostAv = (fra: string) => (fra.match(/<([^>]+)>/)?.[1] || fra).trim().toLowerCase();
const navnAv = (fra: string) => (fra.match(/^"?([^"<]+?)"?\s*</)?.[1] || epostAv(fra).split("@")[0]).trim();
const AUTOMATISK = /(no-?reply|mailer-daemon|notifications?@|mailer@shopify|@shopify\.com|@tiktok|@facebookmail|@google\.com|newsletter|nyhetsbrev|@omnisend|postmaster)/i;

// ---------- Shopify ----------
async function shopToken() {
  const c = await getJson("ks_shop", null);
  if (c?.token && c.utloper > Date.now() + 60e3) return c.token as string;
  const shop = shopDomene();
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: Deno.env.get("SHOPIFY_CLIENT_ID")!, client_secret: Deno.env.get("SHOPIFY_CLIENT_SECRET")! }),
  }).then((x) => x.json());
  if (!r.access_token) throw new Error("Fikk ikke tilgang til Shopify");
  await setKv("ks_shop", JSON.stringify({ token: r.access_token, utloper: Date.now() + (r.expires_in || 3600) * 1000 }));
  return r.access_token as string;
}
function shopDomene() {
  const s = (Deno.env.get("SHOPIFY_SHOP") || "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return s.includes(".") ? s : s + ".myshopify.com";
}
async function shopify(query: string, variables: any, igjen = true): Promise<any> {
  const r = await fetch(`https://${shopDomene()}/admin/api/2025-10/graphql.json`, {
    method: "POST", headers: { "content-type": "application/json", "X-Shopify-Access-Token": await shopToken() },
    body: JSON.stringify({ query, variables }),
  }).then((x) => x.json());
  // Tilgangen kan ha blitt utvidet etter at nøkkelen ble lagret. Hent ny nøkkel og prøv én gang til.
  if (r.errors && igjen && /ACCESS_DENIED|Invalid API key/i.test(JSON.stringify(r.errors))) { await setKv("ks_shop", ""); return shopify(query, variables, false); }
  if (r.errors) throw new Error("Shopify: " + JSON.stringify(r.errors).slice(0, 200));
  return r.data;
}
async function ordreFor(epost: string, tekst: string) {
  const nr = tekst.match(/#?\b(1\d{3,5})\b/)?.[1];
  const q = nr ? `name:#${nr} OR email:"${epost}"` : `email:"${epost}"`;
  const d = await shopify(`query($q:String!){orders(first:3,query:$q,sortKey:CREATED_AT,reverse:true){nodes{
    id legacyResourceId name createdAt email displayFinancialStatus displayFulfillmentStatus totalPriceSet{shopMoney{amount}}
    lineItems(first:10){nodes{title variantTitle quantity unfulfilledQuantity originalUnitPriceSet{shopMoney{amount}}}}
    fulfillments(first:5){createdAt status trackingInfo{number url company}}}}}`, { q });
  const o = (d.orders?.nodes || []).find((x: any) => nr && x.name === "#" + nr) || d.orders?.nodes?.[0];
  if (!o) return null;
  const spor = o.fulfillments.flatMap((f: any) => f.trackingInfo || []);
  return {
    nr: o.name, id: o.legacyResourceId, dato: o.createdAt, sum: Number(o.totalPriceSet.shopMoney.amount),
    betaling: o.displayFinancialStatus, levering: o.displayFulfillmentStatus,
    sendt: o.fulfillments.map((f: any) => f.createdAt).sort()[0] || null,
    sporing: spor.map((t: any) => ({ nr: t.number, url: t.url, firma: t.company })),
    varer: o.lineItems.nodes.map((i: any) => ({ navn: i.title, str: i.variantTitle, antall: i.quantity, ikkeSendt: i.unfulfilledQuantity, pris: Number(i.originalUnitPriceSet.shopMoney.amount) })),
  };
}

// ---------- sortering og svarutkast ----------
let MALER_CACHE: any = null;
async function maler() {
  if (MALER_CACHE) return MALER_CACHE;
  try { MALER_CACHE = await fetch(MALER_URL).then((r) => r.json()); } catch { MALER_CACHE = { maler: [] }; }
  return MALER_CACHE;
}
const VILKAR = `Fakta om CNB (klesmerke, nettbutikk cesarnoirblix.com). Bruk bare dette, ikke lov noe annet:
- 14 dagers angrerett fra dagen etter at kunden mottok varen. Ingen grunn trengs.
- Retur og bytte: kunden sender pakken med Helthjem til postkassen på adressen CNB AS, Abildsøfaret 18, 1187 Oslo. Legg ved navn, e-post og ordrenummer. Kunden betaler frakten selv.
- Unntak: skadet vare, feil på varen eller feil størrelse/vare sendt av oss: da dekker CNB frakten (kunden sender kvitteringen, får fraktkostnaden tilbake).
- Bytte: kunden sender varen tilbake, får beskjed når den er mottatt, bestiller så ny størrelse på nettsiden selv og får pengene for den første tilbake.
- Refusjon til samme betalingsmåte, senest 14 dager etter beskjed om angrerett.
- Frakt i Norge er gratis. Leveringstid 1–2 uker. Til Europa/USA gratis frakt, toll inkludert til Europa, 5–8 virkedager.
- Forhåndsbestilte varer har egen leveringstid som står i varenavnet. Varer på lager sendes først, forhåndsbestilte kommer senere uten ekstra kostnad.
- Alle får automatisk 10 % på hele bestillingen. Studentrabatt gir 20 % på hele bestillingen. Rabatter kan ikke kombineres.
- CNB pakker ikke varene selv: ikke skriv «vi pakker alt selv».
- Samarbeid/influencer/presse: kort takk, sendes videre til grunnleggerne.
- Kunder som har ventet lenge (forsinket eller forhåndsbestilt vare) og vil ha pengene tilbake: bruk malen «venter30». Tilby en rabattkode på 30 % på ett kjøp hvis de beholder bestillingen, men si tydelig at de får pengene tilbake hvis de heller vil det. Skriv koden som {rabattkode}, Linn lager den med en knapp.`;

function regelSortering(tekst: string) {
  // «Landskode» står i alle mailer fra kontaktskjemaet, og ga før feil type «rabatt».
  const t = tekst.toLowerCase().replace(/landskode/g, "");
  const type = /skadet|ødelagt|hull|defekt|løs søm|feil vare|feil størrelse sendt/.test(t) ? "skadet"
    : /bytt|bytte|annen størrelse|større|mindre str/.test(t) ? "bytte"
    : /retur|angre|refus|pengene tilbake/.test(t) ? "retur"
    : /hvor er|sporing|ikke fått|ikke mottatt|levering|pakken/.test(t) ? "pakke"
    : /rabatt|\brabattkode|\bkoden\b|\bkode\b|student|discount/.test(t) ? "rabatt"
    : /endre|avbestill|kanseller|adresse/.test(t) ? "bestilling"
    : /størrelse|passer|lager|kommer .* tilbake/.test(t) ? "foer_kjop" : "annet";
  const kortTakk = t.replace(/[^a-zæøå ]/g, "").trim().split(/\s+/).length <= 6 && /^(tusen )?takk|^ok|^supert|^flott|^perfekt/.test(t.trim());
  const aarsak = /for liten|for små|for trang/.test(t) ? "for_liten" : /for stor|for vid/.test(t) ? "for_stor" : /skadet|ødelagt|hull|defekt/.test(t) ? "skadet" : (type === "retur" ? "annet" : null);
  return { type, trenger_svar: !kortTakk, aarsak };
}
function fyll(tekst: string, sak: Sak) {
  const o = sak.ordre; const pre = o?.varer?.find((v: any) => /forhånd|pre-?order/i.test(v.str || "") && v.ikkeSendt > 0);
  const v: Record<string, string> = {
    rabattkode: "{rabattkode}",
    fornavn: sak.kunde.split(" ")[0], ordre: o?.nr || "[ordrenummer]",
    sporing: o?.sporing?.[0]?.url || (o?.sporing?.[0]?.nr ? `[sporing ${o.sporing[0].nr}]` : "[sporingslenke]"),
    vare: pre ? `${pre.navn} i str. ${pre.str}` : o?.varer?.[0] ? `${o.varer[0].navn} i str. ${o.varer[0].str}` : "[vare]",
    leveringstid: pre?.str?.match(/(\d+\s*[–-]\s*\d+\s*uker)/)?.[1] || "[leveringstid]",
  };
  return tekst.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? `[${k}]`);
}
// Linns egen skrivestil: de siste svarene hun har sendt fra siden eller Gmail. Lagres i «ks_stil» ved hver henting.
function lagStil(saker: Record<string, Sak>) {
  const svar = Object.values(saker).flatMap((x) => x.meldinger.filter((m) => m.fra === "oss" && m.tekst.length > 80 && m.tekst.length < 1500))
    .sort((a, b) => b.tid - a.tid).slice(0, 8).map((m) => m.tekst.trim());
  return svar;
}
async function stilTekst() {
  const svar: string[] = await getJson("ks_stil", []);
  if (!svar.length) return "";
  return `\nSkriv som Linn. Slik skriver hun til kunder (ekte svar hun har sendt, eldre saker). Etterlign tonen, lengden, hilsenen og ordvalget hennes, ikke innholdet:\n${svar.map((t, i) => `--- Eksempel ${i + 1}:\n${t}`).join("\n")}\n`;
}
async function ai(prompt: string, maks = 2000) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("AI er ikke slått på");
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ model: MODELL, max_tokens: maks, messages: [{ role: "user", content: prompt }] }) }).then((x) => x.json());
  if (r.error) throw new Error("AI: " + (r.error.message || r.error.type));
  return (r.content || []).map((c: any) => c.text || "").join("");
}
const traadTekst = (sak: Sak) => sak.meldinger.map((x) => `--- ${x.fra === "kunde" ? "KUNDE" : "CNB"} (${new Date(x.tid).toISOString().slice(0, 16)}):\n${x.tekst}`).join("\n");
const arkTekst = (sak: Sak) => sak.ark ? `\nLinns egne notater om saken (fra arket hennes): ${JSON.stringify(sak.ark)}\n` : "";

// Linn ber om en endring i utkastet («kortere», «mer vennlig», «si at vi sender ny str»). Returnerer nytt utkast.
async function juster(sak: Sak, utkast: string, instruks: string) {
  const tidligere = (sak.chat || []).slice(-6).map((c) => `${c.fra === "linn" ? "Linn" : "Du"}: ${c.tekst}`).join("\n");
  const prompt = `Du hjelper Linn i kundeservice hos klesmerket CNB med å skrive svar til en kunde. Linn sender selv.
${VILKAR}
${await stilTekst()}
Ordre fra Shopify: ${JSON.stringify(sak.ordre || "fant ingen ordre på e-posten")}
${arkTekst(sak)}
Mailtråd (eldst først):
${traadTekst(sak)}

Nåværende utkast:
${utkast}
${tidligere ? `\nTidligere ønsker fra Linn i denne saken:\n${tidligere}\n` : ""}
Linn ber om: ${instruks}

Skriv utkastet på nytt slik Linn ber om. Behold det som var riktig. Samme språk som kunden skrev på, med mindre Linn ber om noe annet. Du-form, ikke tankestrek, ikke lov noe som ikke står i faktaene, det du ikke vet skriver du i [klammer]. Avslutt med nøyaktig denne signaturen: «${SIGNATUR.replace(/\n/g, "\\n")}».
Svar KUN med selve mailteksten, ingen forklaring.`;
  return (await ai(prompt)).trim().replace(/^```\w*\n?|```$/g, "").trim();
}

async function vurder(sak: Sak) {
  const m = await maler();
  const siste = [...sak.meldinger].reverse().find((x) => x.fra === "kunde");
  const regel = regelSortering((sak.emne + "\n" + (siste?.tekst || "")));
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) {
    const mal = m.maler.find((x: any) => ({ retur: "retur", bytte: "bytte", pakke: sak.ordre?.sporing?.length ? "sendt" : "ikkesendt", skadet: "skadet", rabatt: "rabatt", bestilling: "endre", foer_kjop: "storrelse" } as any)[regel.type] === x.id);
    return { ...regel, mal: mal?.id || "", utkast: regel.trenger_svar && mal ? fyll(mal.tekst, sak) : "" };
  }
  const prompt = `Du hjelper Linn i kundeservice hos klesmerket CNB. Les mailtråden og ordren, sorter saken og skriv et svarutkast som Linn kan sende etter å ha lest over.
${VILKAR}

Svarmaler (bruk den som passer best som utgangspunkt, tilpass til det kunden faktisk spør om):
${m.maler.map((x: any) => `[${x.id}] ${x.tittel}\n${x.tekst}`).join("\n\n")}

Ordre fra Shopify: ${JSON.stringify(sak.ordre || "fant ingen ordre på e-posten")}

${arkTekst(sak)}${await stilTekst()}
Mailtråd (eldst først):
${traadTekst(sak)}

Regler for utkastet: svar på akkurat det kunden spør om og det dere har snakket om tidligere i tråden. Skriv på samme språk som kunden (norsk, svensk, dansk eller engelsk). Kort, vennlig og konkret, du-form, ikke tankestrek, avslutt med nøyaktig denne signaturen: «${SIGNATUR.replace(/\n/g, "\\n")}». Fyll inn navn, ordrenummer og sporing fra ordren. Det du ikke vet, skriver du i [klammer] så Linn fyller inn. La {rabattkode} stå som den er. Ikke lov noe som ikke står i faktaene.
Typer: ${TYPER.join(", ")}. trenger_svar=false hvis kunden bare sier takk/ok, eller det er reklame/spam/automatisk mail.
aarsak (bare for retur/bytte): for_liten, for_stor, skadet, ombestemt, annet, ellers null.
Svar KUN med JSON: {"type":"...","trenger_svar":true,"aarsak":null,"mal":"mal-id eller tom","emne":"kort emne på norsk, maks 6 ord","utkast":"..."}`;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ model: MODELL, max_tokens: 2000, messages: [{ role: "user", content: prompt }] }) }).then((x) => x.json());
    const t = (r.content || []).map((c: any) => c.text || "").join("").match(/\{[\s\S]*\}/);
    const j = JSON.parse(t![0]);
    return { type: TYPER.includes(j.type) ? j.type : regel.type, trenger_svar: j.trenger_svar !== false, aarsak: j.aarsak || null, mal: j.mal || "", emne: j.emne || "", utkast: j.trenger_svar === false ? "" : String(j.utkast || "") };
  } catch { return { ...regel, mal: "", utkast: "" }; }
}

// ---------- henting av mailer ----------
// Gjør én Gmail-tråd om til en sak. «gammelImport» = sak fra før siden fantes: sorteres med enkle regler,
// og bare de som fortsatt venter på svar får AI-utkast.
async function behandle(t: { id: string; historyId: string }, saker: Record<string, Sak>, min: string, ctx: { vurdert: number; maks: number; nye: number }, gammelImport = false) {
  const gammel = saker[t.id];
  if (gammel && gammel.historyId === t.historyId) return;
  const tr = await gmail(`/threads/${t.id}?format=full`);
  const msgs = (tr.messages || []).filter((m: any) => !(m.labelIds || []).includes("DRAFT"));
  const meldinger: Melding[] = msgs.map((m: any) => {
    const fra = header(m, "From"); const oss = epostAv(fra) === min || epostAv(fra) === ADRESSE;
    return { id: m.id, fra: oss ? "oss" : "kunde", navn: navnAv(fra), tid: Number(m.internalDate), tekst: rens(tekstFra(m.payload)), msgId: header(m, "Message-ID") || header(m, "Message-Id") };
  });
  const forsteKunde = meldinger.find((x) => x.fra === "kunde");
  if (!forsteKunde) return; // tråder vi har startet selv
  const fm = msgs.find((m: any) => m.id === forsteKunde.id);
  const epost = epostAv(header(fm, "Reply-To") || header(fm, "From"));
  const sisteKunde = [...meldinger].reverse().find((x) => x.fra === "kunde")!;
  const sisteErKunde = meldinger[meldinger.length - 1].fra === "kunde";
  const sak: Sak = gammel ? { ...gammel } : {
    id: t.id, kunde: forsteKunde.navn, epost, emne: header(msgs[0], "Subject") || "(uten emne)", type: "annet", status: "ny",
    meldinger: [], notater: [], utkast: "", mal: "", aarsak: null, ordre: null, historyId: "", opprettet: forsteKunde.tid, oppdatert: 0, forsteSvar: null,
  };
  const nyKundemelding = !gammel || sisteKunde.id !== [...gammel.meldinger].reverse().find((x) => x.fra === "kunde")?.id;
  sak.meldinger = meldinger; sak.historyId = t.historyId; sak.oppdatert = meldinger[meldinger.length - 1].tid;
  sak.forsteSvar = meldinger.find((x) => x.fra === "oss" && x.tid > forsteKunde.tid)?.tid || null;
  saker[t.id] = sak;
  if (AUTOMATISK.test(epost)) { sak.ikkeSvar = true; sak.status = "ferdig"; return; }
  if (!gammel) ctx.nye++;
  if (gammelImport && !gammel) {
    // Status ut fra hvem som skrev sist: vi svarte sist = ferdig, kunden skrev sist etter at vi har svart = pågår, aldri svart = ny.
    const r = regelSortering(sak.emne + "\n" + sisteKunde.tekst);
    sak.type = r.type; sak.aarsak = r.aarsak;
    sak.status = !sisteErKunde ? "ferdig" : sak.forsteSvar ? "pågår" : "ny";
    if (sisteErKunde && !r.trenger_svar) { sak.status = "ferdig"; sak.ikkeSvar = true; }
    if (sak.status === "ferdig") return;
  }
  // Kunden har skrevet igjen i en sak Linn har fjernet: vis den igjen.
  if (gammel?.skjult && nyKundemelding && sisteErKunde) { sak.skjult = false; sak.notater.push("Vist igjen: kunden skrev på nytt"); }
  if (nyKundemelding && sisteErKunde) {
    if (!sak.ordre || (sak.ordre as any).feil) { try { sak.ordre = await ordreFor(epost, meldinger.map((x) => x.tekst).join(" ") + " " + sak.emne); } catch (e) { sak.ordre = { feil: String((e as Error).message) }; } }
    if (ctx.vurdert < ctx.maks) {
      ctx.vurdert++;
      const v: any = await vurder(sak);
      sak.type = v.type; sak.aarsak = v.aarsak ?? sak.aarsak; sak.mal = v.mal; sak.utkast = v.utkast;
      if (v.emne && !gammel) sak.emne = v.emne;
      if (!v.trenger_svar) { sak.status = "ferdig"; sak.ikkeSvar = true; if (!gammel) sak.notater.push("Lukket automatisk: trenger ikke svar"); }
      else if (gammel && gammel.status === "ferdig") { sak.status = "ny"; sak.ikkeSvar = false; sak.notater.push("Åpnet igjen: kunden skrev på nytt"); }
    }
  }
}
// Mail fra kontaktskjemaet i nettbutikken kommer fra «CNB (Shopify)». Hent kundens navn fra «Name:» i teksten.
function kontaktskjemaNavn(sak: Sak) {
  const t = sak.meldinger.find((x) => x.fra === "kunde")?.tekst || "";
  if (!/contact form|kontaktskjema/i.test(t) && !/shopify/i.test(sak.kunde)) return;
  // Påmelding til ventelista (bare land, telefon og hvilke plagg) trenger ikke svar.
  if (/\nVenteliste:\s*\n/i.test(t) && !/\n(Body|Melding|Kommentar|Comment):\s*\n/i.test(t)) {
    sak.kunde = "Venteliste" + ((t.match(/\nTelefon:\s*\n\s*([^\n]+)/i) || [])[1] ? " (" + t.match(/\nTelefon:\s*\n\s*([^\n]+)/i)![1].trim() + ")" : "");
    if (!sak.forsteSvar && sak.status !== "ferdig" && !sak.notater.some((n) => /venteliste/i.test(n))) { sak.status = "ferdig"; sak.ikkeSvar = true; sak.utkast = ""; sak.notater.push("Lukket automatisk: påmelding til venteliste"); }
    return;
  }
  const m = t.match(/(?:^|\n)\s*(?:Name|Navn):?\s*\n?\s*([^\n]{2,60})/i);
  if (m && !/^(Email|E-post|Phone|Telefon):?$/i.test(m[1].trim())) sak.kunde = m[1].trim();
}
// Henting og import tar ofte 30+ sekunder. Leser vi saker ved start og skriver alt tilbake etterpå,
// forsvinner det Linn gjorde i mellomtiden. Derfor: les på nytt rett før lagring, og behold Linns
// versjon av saker hun har endret etter at kjøringen startet (nye meldinger fra mailen tas med).
async function lagre(saker: Record<string, Sak>, start = 0) {
  if (start) {
    const fersk: Record<string, Sak> = await getJson("ks_saker", {});
    for (const [id, f] of Object.entries(fersk)) {
      const v = saker[id];
      if (!v) { saker[id] = f; continue; }
      if ((f.endret || 0) > start) {
        const kjente = new Set(f.meldinger.map((m) => m.id));
        const nye = v.meldinger.filter((m) => !kjente.has(m.id));
        if (nye.length) { f.meldinger = [...f.meldinger, ...nye].sort((a, b) => a.tid - b.tid); f.oppdatert = Math.max(f.oppdatert, v.oppdatert); }
        if (!f.forsteSvar && v.forsteSvar) f.forsteSvar = v.forsteSvar;
        saker[id] = f;
      }
    }
  }
  Object.values(saker).forEach(kontaktskjemaNavn);
  // Ny signatur (Linn, 3. des): bytt ut den gamle i utkast som allerede er laget.
  Object.values(saker).forEach((sak) => { if (sak.utkast) sak.utkast = sak.utkast.replace(/Hilsen Linn\s*\n\s*CNB kundeservice\s*$/i, SIGNATUR); });
  // Rett opp saker som fikk «rabatt» bare fordi kontaktskjemaet skriver «Landskode».
  Object.values(saker).forEach((sak) => {
    if (sak.type !== "rabatt") return;
    const tekst = sak.emne + "\n" + sak.meldinger.filter((x) => x.fra === "kunde").map((x) => x.tekst).join("\n");
    if (!/rabatt|kode(?!:)|student|discount/i.test(tekst.replace(/landskode/gi, ""))) sak.type = regelSortering(tekst).type;
  });
  const alle = Object.values(saker).sort((a, b) => b.oppdatert - a.oppdatert).slice(0, 3000);
  await setKv("ks_saker", JSON.stringify(Object.fromEntries(alle.map((s) => [s.id, s]))));
  return alle;
}
// Lagre én sak: les resten på nytt rett før skriving, så vi ikke overskriver andre endringer.
async function lagreEn(sak: Sak) {
  sak.endret = Date.now();
  const fersk: Record<string, Sak> = await getJson("ks_saker", {});
  const f = fersk[sak.id];
  if (f) { const kjente = new Set(sak.meldinger.map((m) => m.id)); const nye = f.meldinger.filter((m) => !kjente.has(m.id)); if (nye.length) sak.meldinger = [...sak.meldinger, ...nye].sort((a, b) => a.tid - b.tid); }
  fersk[sak.id] = sak;
  await setKv("ks_saker", JSON.stringify(fersk));
}
// ---------- Linns ark (Google Sheets) ----------
// Linn fører saker i arket «Kunder». Siden leser det og kobler hver rad til saken med samme e-post
// (eller ordrenummer). Status i arket styrer status på siden, men bare når Linn har endret den i arket,
// så en kunde som skriver igjen etter «Ferdig» fortsatt dukker opp som ny.
const arkTilStatus = (s: string): Sak["status"] | null => {
  const x = s.trim().toLowerCase();
  if (!x) return null;
  if (x.startsWith("ferdig") || x.startsWith("avvist")) return "ferdig";
  if (x.startsWith("venter") || x.startsWith("pågår")) return "pågår";
  if (x === "ny") return "ny";
  return null;
};
const kunTall = (x: string) => (String(x || "").match(/\d{3,6}/) || [""])[0];
function arkDato(x: string) {
  const m = String(x || "").match(/(\d{1,2})\.(\d{1,2})\.(\d{2,4})/);
  if (!m) return 0;
  const aar = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return new Date(aar, Number(m[2]) - 1, Number(m[1])).getTime();
}
async function lesArk(): Promise<{ rader: (ArkRad & { epost: string })[] }> {
  const a = await getJson("ks_ark", null);
  if (!a?.id) throw new Error("Arket er ikke koblet til");
  const t = await googleToken();
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${a.id}/values/${encodeURIComponent((a.fane || "KUNDER") + "!A1:R2000")}?valueRenderOption=FORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`, { headers: { authorization: "Bearer " + t } });
  const j = await r.json();
  if (!r.ok) throw new Error("Google-arket: " + (j.error?.status === "PERMISSION_DENIED" ? "kundeservice@ har ikke tilgang. Del arket med kundeservice@cesarnoirblix.com, og koble til mailen på nytt hvis det står her fortsatt." : j.error?.message || r.status));
  const rader: (ArkRad & { epost: string })[] = [];
  (j.values || []).forEach((v: string[], i: number) => {
    const c = (n: number) => String(v[n] ?? "").trim();
    if (i === 0 || !c(5).includes("@") && !kunTall(c(2))) return; // overskrift, seksjonslinjer og tomme rader
    rader.push({ rad: i + 1, dato: c(0), type: c(1), ordre: c(2), epost: c(5).toLowerCase(), produkt: c(8), aarsak: c(9), status: c(10), losning: c(11), fulgtOpp: c(12), returpakke: c(13), kommentar: c(14), kundeservice: c(15), cnb: c(16) });
  });
  return { rader };
}
// Kobler arket til sakene. Returnerer hvor mange som fikk ny status.
async function synkArk(saker: Record<string, Sak>) {
  const { rader } = await lesArk();
  let endret = 0, koblet = 0;
  for (const sak of Object.values(saker)) {
    const nr = kunTall(sak.ordre?.nr || "");
    const treff = rader.filter((r) => (r.epost && r.epost === (sak.epost || "").toLowerCase()) || (nr && kunTall(r.ordre) === nr));
    if (!treff.length) continue;
    // Flere rader på samme kunde: ta raden med dato nærmest saken.
    const rad = treff.sort((a, b) => Math.abs((arkDato(a.dato) || 0) - sak.opprettet) - Math.abs((arkDato(b.dato) || 0) - sak.opprettet))[0];
    const { epost: _e, ...uten } = rad;
    sak.ark = uten; koblet++;
    const ny = arkTilStatus(rad.status);
    // En gammel rad skal ikke lukke en ny sak fra samme kunde måneder senere.
    const naer = !arkDato(rad.dato) || Math.abs(arkDato(rad.dato) - sak.opprettet) < 30 * 864e5;
    if (ny && naer && rad.status !== sak.arkStatus) {
      if (sak.status !== ny) { sak.status = ny; if (ny === "ferdig") sak.utkast = ""; endret++; }
      sak.arkStatus = rad.status;
    }
  }
  await setKv("ks_ark_sist", JSON.stringify({ tid: Date.now(), rader: rader.length, koblet, endret }));
  return { rader: rader.length, koblet, endret };
}
const arkId = (x: string) => (String(x).match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/) || String(x).match(/^([a-zA-Z0-9_-]{30,})$/) || [])[1] || "";

const grunnSok = (g: any) => `${g.filter || ""} -in:spam -in:trash -in:chats -in:drafts`.trim();

// Linn kan ha svart i en ny mail i stedet for å svare i samme tråd (vanlig for mailer fra kontaktskjemaet).
// Se etter sendt mail til kunden etter at saken kom inn. Finnes det, er saken besvart.
async function svartIEgenTraad(sak: Sak) {
  sak.sjekket = Date.now();
  if (sak.forsteSvar || !sak.epost) return false;
  const q = `in:sent to:${sak.epost} after:${Math.floor(sak.opprettet / 1000)}`;
  const l = await gmail(`/messages?maxResults=1&q=${encodeURIComponent(q)}`);
  const m = l.messages?.[0];
  if (!m) return false;
  const msg = await gmail(`/messages/${m.id}?format=metadata&metadataHeaders=Date`);
  const tid = Number(msg.internalDate) || Date.now();
  sak.forsteSvar = tid;
  if (sak.status !== "ferdig") { sak.status = "ferdig"; sak.utkast = ""; sak.notater.push(`Besvart i en egen mail ${new Date(tid).toLocaleDateString("nb-NO")} (funnet i Sendt)`); }
  return true;
}
async function sjekkSvar(maks: number) {
  const t0 = Date.now();
  const saker: Record<string, Sak> = await getJson("ks_saker", {});
  const aapne = Object.values(saker).filter((x) => x.status !== "ferdig" && !x.skjult && !x.forsteSvar && (!x.sjekket || Date.now() - x.sjekket > 12 * 36e5)).slice(0, maks);
  let funnet = 0;
  for (const sak of aapne) { try { if (await svartIEgenTraad(sak)) funnet++; } catch { /* prøv igjen neste gang */ } }
  const alle = await lagre(saker, t0);
  return { sjekket: aapne.length, funnet, saker: alle };
}

// Nye og oppdaterte mailer siste 7 dager (også arkiverte og svar vi har sendt).
async function hent() {
  const t0 = Date.now();
  const saker: Record<string, Sak> = await getJson("ks_saker", {});
  const g = await getJson("ks_google", {});
  const min = (g.epost || ADRESSE).toLowerCase();
  const list = await gmail(`/threads?maxResults=40&q=${encodeURIComponent(grunnSok(g) + " newer_than:7d")}`);
  const ctx = { vurdert: 0, maks: 12, nye: 0 };
  for (const t of list.threads || []) await behandle(t, saker, min, ctx);
  // Sjekk noen få åpne saker om gangen om de er besvart i en egen mail.
  for (const sak of Object.values(saker).filter((x) => x.status !== "ferdig" && !x.skjult && !x.forsteSvar && (!x.sjekket || Date.now() - x.sjekket > 12 * 36e5)).slice(0, 5)) {
    try { await svartIEgenTraad(sak); } catch { /* prøv igjen neste gang */ }
  }
  // Ferdig utkast på alle åpne saker der kunden skrev sist, så Linn slipper å vente når hun åpner dem.
  try { await setKv("ks_stil", JSON.stringify(lagStil(saker))); } catch { /* ikke viktig */ }
  if (Deno.env.get("ANTHROPIC_API_KEY")) {
    const mangler = Object.values(saker).filter((x) => x.status !== "ferdig" && !x.skjult && !x.ikkeSvar && !x.utkast && x.meldinger.length && x.meldinger[x.meldinger.length - 1].fra === "kunde")
      .sort((a, b) => b.oppdatert - a.oppdatert).slice(0, Math.max(0, 4 - ctx.vurdert));
    for (const sak of mangler) { try { const v: any = await vurder(sak); if (v.utkast) { sak.utkast = v.utkast; sak.mal = v.mal; } } catch { /* neste gang */ } }
  }
  try { if ((await getJson("ks_ark", null))?.id) await synkArk(saker); } catch (e) { await setKv("ks_ark_sist", JSON.stringify({ tid: Date.now(), feil: String((e as Error).message) })); }
  const alle = await lagre(saker, t0);
  await setKv("ks_sist", String(Date.now()));
  return { nye: ctx.nye, saker: alle };
}

// Henter ALLE gamle saker, 25 tråder per kall. Siden kaller igjen til «ferdig» er true.
async function importer(start: boolean) {
  const t0 = Date.now();
  const saker: Record<string, Sak> = await getJson("ks_saker", {});
  const g = await getJson("ks_google", {});
  const min = (g.epost || ADRESSE).toLowerCase();
  const st = start ? { side: "", antall: 0 } : await getJson("ks_import", { side: "", antall: 0 });
  if (st.ferdig) return { ferdig: true, antall: st.antall, saker: Object.values(saker) };
  const list = await gmail(`/threads?maxResults=25&q=${encodeURIComponent(grunnSok(g))}${st.side ? "&pageToken=" + st.side : ""}`);
  const ctx = { vurdert: 0, maks: 4, nye: 0 };
  for (const t of list.threads || []) await behandle(t, saker, min, ctx, true);
  const ny = { side: list.nextPageToken || "", antall: st.antall + (list.threads || []).length, ferdig: !list.nextPageToken, anslag: list.resultSizeEstimate };
  await setKv("ks_import", JSON.stringify(ny));
  const alle = await lagre(saker, t0);
  return { ...ny, saker: alle };
}

// ---------- sending ----------
const hodeKode = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64enc(s)}?=`;
async function send(sak: Sak, tekst: string) {
  const g = await getJson("ks_google", {});
  const fra = g.epost || ADRESSE;
  const siste = [...sak.meldinger].reverse().find((x) => x.msgId);
  const emne = /^re:/i.test(sak.emne) ? sak.emne : "Re: " + (sak.meldinger.length ? (await gmail(`/threads/${sak.id}?format=metadata&metadataHeaders=Subject`)).messages?.[0]?.payload?.headers?.find((h: any) => h.name === "Subject")?.value || sak.emne : sak.emne);
  // HTML-versjon med CNB-logoen under signaturen. Ren tekst sendes også, for e-postprogrammer uten HTML.
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111">${esc(tekst).replace(/kundeservice@cesarnoirblix\.com/g, '<a href="mailto:kundeservice@cesarnoirblix.com">kundeservice@cesarnoirblix.com</a>').replace(/\n/g, "<br>")}`
    + (tekst.includes("Cesar Noir Blix") ? `<br><br><img src="${LOGO}" alt="CNB" width="80" style="display:block;border:0;height:auto">` : "") + "</div>";
  const grense = "cnb-" + crypto.randomUUID();
  const raw = [
    `From: CNB kundeservice <${fra}>`, `To: ${sak.epost}`, `Subject: ${hodeKode(/^re:/i.test(emne) ? emne : "Re: " + emne)}`,
    ...(siste?.msgId ? [`In-Reply-To: ${siste.msgId}`, `References: ${sak.meldinger.map((m) => m.msgId).filter(Boolean).join(" ")}`] : []),
    "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${grense}"`, "",
    `--${grense}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64enc(tekst).replace(/.{76}/g, "$&\r\n"),
    `--${grense}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64enc(html).replace(/.{76}/g, "$&\r\n"),
    `--${grense}--`, "",
  ].join("\r\n");
  const r = await gmail("/messages/send", { method: "POST", body: JSON.stringify({ raw: b64enc(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), threadId: sak.id }) });
  return r.id as string;
}

// ---------- server ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);

  // Google sender brukeren hit etter innlogging.
  if (req.method === "GET" && url.searchParams.get("code") && url.searchParams.get("state")) {
    const st = await getKv("ks_oauth_state");
    if (!st || st !== url.searchParams.get("state")) return Response.redirect(APP + "/?google=feil", 302);
    await setKv("ks_oauth_state", "");
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: url.searchParams.get("code")!, client_id: Deno.env.get("GOOGLE_CLIENT_ID")!, client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET")!, redirect_uri: SELF, grant_type: "authorization_code" }),
    }).then((x) => x.json());
    if (!r.refresh_token) return Response.redirect(APP + "/?google=feil", 302);
    const prof = await fetch(GMAIL + "/profile", { headers: { authorization: "Bearer " + r.access_token } }).then((x) => x.json());
    const epost = String(prof.emailAddress || "").toLowerCase();
    // Er det en annen innboks (f.eks. hei@) som får kundeservice-mailene, hentes bare mail sendt til kundeservice@.
    const filter = epost === ADRESSE ? "" : `{to:${ADRESSE} deliveredto:${ADRESSE} cc:${ADRESSE}}`;
    await setKv("ks_google", JSON.stringify({ refresh: r.refresh_token, access: r.access_token, utloper: Date.now() + (r.expires_in || 3000) * 1000, epost, filter }));
    return Response.redirect(APP + "/?google=ok", 302);
  }

  const tok = req.headers.get("x-cnb") || "";
  if (!tok || !Deno.env.get("KS_HASH") || (await sha(tok)) !== Deno.env.get("KS_HASH")) return json({ feil: "Feil passord" }, 401);

  try {
    const b = req.method === "POST" ? await req.json() : Object.fromEntries(url.searchParams);
    const hva = b.hva || "status";
    if (hva === "status") {
      const g = await getJson("ks_google", null);
      let shop = false; try { await shopToken(); shop = true; } catch { /* ikke koblet */ }
      const imp = await getJson("ks_import", null);
      return json({ importert: !!imp?.ferdig, gmail: g?.refresh ? g.epost : null, shopify: shop, ai: !!Deno.env.get("ANTHROPIC_API_KEY"), google_oppsett: !!Deno.env.get("GOOGLE_CLIENT_ID"), sist: Number(await getKv("ks_sist")) || null, ark: (await getJson("ks_ark", null))?.id ? await getJson("ks_ark_sist", {}) : null });
    }
    if (hva === "ark_koble") {
      const id = arkId(String(b.url || ""));
      if (!id) return json({ feil: "Lim inn lenken til Google-arket (docs.google.com/spreadsheets/…)" }, 400);
      await setKv("ks_ark", JSON.stringify({ id, fane: String(b.fane || "KUNDER") }));
      const t0 = Date.now();
      const saker: Record<string, Sak> = await getJson("ks_saker", {});
      try { const r = await synkArk(saker); const alle = await lagre(saker, t0); return json({ ...r, saker: alle }); }
      catch (e) { return json({ feil: String((e as Error).message) }, 400); }
    }
    if (hva === "google_start") {
      if (!Deno.env.get("GOOGLE_CLIENT_ID")) return json({ feil: "GOOGLE_CLIENT_ID mangler i Supabase." }, 400);
      const state = crypto.randomUUID();
      await setKv("ks_oauth_state", state);
      const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      u.search = new URLSearchParams({ client_id: Deno.env.get("GOOGLE_CLIENT_ID")!, redirect_uri: SELF, response_type: "code", scope: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/spreadsheets.readonly", access_type: "offline", prompt: "consent", login_hint: ADRESSE, state }).toString();
      return json({ url: u.toString() });
    }
    if (hva === "saker") {
      const saker: Record<string, Sak> = await getJson("ks_saker", {});
      return json({ saker: Object.values(saker), sist: Number(await getKv("ks_sist")) || null });
    }
    if (hva === "hent") return json(await hent());
    if (hva === "importer") return json(await importer(!!b.start));
    if (hva === "sjekk_svar") return json(await sjekkSvar(Math.min(Number(b.maks) || 25, 60)));

    const saker: Record<string, Sak> = await getJson("ks_saker", {});
    const sak = saker[String(b.id)];
    if (!sak) return json({ feil: "Fant ikke saken" }, 404);
    if (hva === "oppdater") {
      if (b.status && ["ny", "pågår", "ferdig"].includes(b.status)) sak.status = b.status;
      if (typeof b.utkast === "string") sak.utkast = b.utkast.slice(0, 10000);
      if (typeof b.mal === "string") sak.mal = b.mal;
      if (b.notat) sak.notater.push(String(b.notat).slice(0, 2000));
      if (b.type && TYPER.includes(b.type)) sak.type = b.type;
      // «Fjern fra siden»: skjules på siden, men mailen blir liggende i Gmail.
      if (b.skjul === true) { sak.skjult = true; sak.status = "ferdig"; sak.ikkeSvar = true; sak.utkast = ""; }
      if (b.skjul === false) sak.skjult = false;
    } else if (hva === "send") {
      const tekst = String(b.tekst || "").trim();
      if (!tekst) return json({ feil: "Svaret er tomt" }, 400);
      const id = await send(sak, tekst);
      sak.meldinger.push({ id, fra: "oss", navn: "Linn", tid: Date.now(), tekst });
      sak.forsteSvar = sak.forsteSvar || Date.now();
      sak.utkast = ""; sak.chat = []; sak.status = b.ferdig ? "ferdig" : "pågår"; sak.oppdatert = Date.now();
    } else if (hva === "ordre") {
      sak.ordre = await ordreFor(String(b.epost || sak.epost), String(b.nr || ""));
    } else if (hva === "rabattkode") {
      // 30 % på ett kjøp, kan brukes én gang, kan ikke kombineres med andre rabatter. Gyldig i 90 dager.
      const kode = "CNB30-" + crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
      const d = await shopify(`mutation($d:DiscountCodeBasicInput!){discountCodeBasicCreate(basicCodeDiscount:$d){codeDiscountNode{id} userErrors{field message}}}`, { d: {
        title: `30 % til ${sak.kunde} (${sak.ordre?.nr || "kundeservice"})`, code: kode, startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 90 * 864e5).toISOString(),
        customerSelection: { all: true }, customerGets: { value: { percentage: 0.3 }, items: { all: true } },
        usageLimit: 1, appliesOncePerCustomer: true, combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
      } });
      const feil = d.discountCodeBasicCreate?.userErrors || [];
      if (feil.length) return json({ feil: "Shopify: " + feil.map((x: any) => x.message).join(", ") }, 400);
      sak.notater.push(`Rabattkode ${kode} (30 %, ett kjøp, 90 dager) laget`);
      sak.utkast = (sak.utkast || "").replace(/\{rabattkode\}|\[rabattkode\]/g, kode);
      await lagreEn(sak);
      return json({ sak, kode });
    } else if (hva === "juster") {
      const instruks = String(b.instruks || "").trim().slice(0, 1000);
      if (!instruks) return json({ feil: "Skriv hva som skal endres" }, 400);
      const ny = await juster(sak, String(b.utkast ?? sak.utkast ?? ""), instruks);
      if (!ny) return json({ feil: "Fikk ikke noe svar fra AI. Prøv igjen." }, 500);
      sak.utkast = ny;
      sak.chat = [...(sak.chat || []), { fra: "linn" as const, tekst: instruks, tid: Date.now() }].slice(-20);
    } else if (hva === "nytt_utkast") {
      const v: any = await vurder(sak);
      sak.utkast = v.utkast; sak.mal = v.mal; sak.type = v.type;
    } else return json({ feil: "Ukjent handling" }, 400);
    await lagreEn(sak);
    return json({ sak });
  } catch (e) {
    return json({ feil: String((e as Error).message || e) }, 500);
  }
});
