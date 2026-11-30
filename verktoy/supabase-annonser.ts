// Supabase Edge Function «annonser» for CNB Annonser.
// Holder TikTok-nøkkelen på serveren. Appen sender bare et avledet passord-token.
// Secrets i Supabase: TIKTOK_APP_ID, TIKTOK_SECRET, CNB_APP_HASH (+ SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY finnes fra før).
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
const dag = (d: number) => new Date(Date.now() + 3600e3 - d * 864e5).toISOString().slice(0, 10);

async function kampanjer(dager: number) {
  const [rep, kamp] = await Promise.all([
    tt("/report/integrated/get/", {
      advertiser_id: ADV, report_type: "BASIC", data_level: "AUCTION_CAMPAIGN", dimensions: ["campaign_id"],
      metrics: ["campaign_name", "spend", "complete_payment", "complete_payment_roas", "cpm", "impressions", "clicks", "ctr"],
      start_date: dag(dager - 1), end_date: dag(0), page_size: 200,
    }),
    tt("/campaign/get/", { advertiser_id: ADV, page_size: 200 }),
  ]);
  const info: Record<string, any> = {};
  for (const c of kamp.list || []) info[c.campaign_id] = c;
  const rows = (rep.list || []).map((x: any) => {
    const i = info[x.dimensions.campaign_id] || {};
    const m = x.metrics;
    return {
      id: x.dimensions.campaign_id, plattform: "TikTok", navn: m.campaign_name,
      status: i.operation_status === "ENABLE" ? "Active" : "Paused",
      budsjett: i.budget_mode === "BUDGET_MODE_INFINITE" ? null : Number(i.budget) || null,
      brukt: Number(m.spend), kjop: Number(m.complete_payment), roas: Number(m.complete_payment_roas),
      cpm: Number(m.cpm), visninger: Number(m.impressions), klikk: Number(m.clicks), ctr: m.ctr + "%",
      laget: i.create_time || null,
    };
  }).filter((r: any) => r.brukt > 0 || r.status === "Active");
  return { fra: dag(dager - 1), til: dag(0), hentet: new Date().toISOString(), kampanjer: rows };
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

  // 2) Alt annet krever koden til appen.
  const tok = req.headers.get("x-cnb") || "";
  if (!tok || (await sha(tok)) !== Deno.env.get("CNB_APP_HASH")) return json({ feil: "Ikke tilgang" }, 401);

  try {
    const b = req.method === "POST" ? await req.json() : Object.fromEntries(url.searchParams);
    const hva = b.hva || "tall";
    if (hva === "status") return json({ tiktok: !!(await getKv("tiktok_token")) });
    if (hva === "tall") return json(await kampanjer(Math.min(Math.max(Number(b.dager) || 7, 1), 30)));
    if (hva === "av" || hva === "pa") {
      const id = String(b.id);
      await tt("/campaign/status/update/", null, { advertiser_id: ADV, campaign_ids: [id], operation_status: hva === "av" ? "DISABLE" : "ENABLE" });
      await logg(hva === "av" ? "Skrudd av" : "Skrudd på", { id, navn: b.navn, av: "knapp i appen" });
      return json({ ok: true });
    }
    if (hva === "budsjett") {
      const id = String(b.id);
      const k = (await tt("/campaign/get/", { advertiser_id: ADV, filtering: { campaign_ids: [id] } })).list?.[0];
      if (!k || k.budget_mode === "BUDGET_MODE_INFINITE") return json({ feil: "Kampanjen har ikke kampanjebudsjett. Budsjettet ligger på annonsegruppene." }, 400);
      const nytt = Math.round(Number(k.budget) * 1.2);
      await tt("/campaign/update/", null, { advertiser_id: ADV, campaign_id: id, budget: nytt });
      await logg("Budsjett +20 %", { id, navn: k.campaign_name, fra: Number(k.budget), til: nytt, av: "knapp i appen" });
      return json({ ok: true, fra: Number(k.budget), til: nytt });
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
