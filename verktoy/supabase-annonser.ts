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

    if (hva === "grupper") {
      const d = await tt("/adgroup/get/", { advertiser_id: ADV, page_size: 200, filtering: { primary_status: "STATUS_ALL" } });
      const camp = await tt("/campaign/get/", { advertiser_id: ADV, page_size: 200 });
      const cn: Record<string, string> = {};
      for (const c of camp.list || []) cn[c.campaign_id] = c.campaign_name;
      const g = (d.list || []).filter((x: any) => x.operation_status !== "DELETE").map((x: any) => ({
        id: x.adgroup_id, navn: x.adgroup_name, kampanje: cn[x.campaign_id] || "", pa: x.operation_status === "ENABLE",
        budsjett: Number(x.budget) || null, laget: x.create_time,
      }));
      return json({ grupper: g });
    }
    if (hva === "mal") {
      const d = await tt("/ad/get/", { advertiser_id: ADV, page_size: 20, filtering: { adgroup_ids: [String(b.adgroup_id)] } });
      const a = (d.list || []).find((x: any) => x.landing_page_url) || (d.list || [])[0];
      if (!a) return json({ feil: "Fant ingen annonse i den gruppen å kopiere oppsettet fra." }, 400);
      return json({ tekst: a.ad_text, lenke: a.landing_page_url, cta: a.call_to_action });
    }
    if (hva === "opplasting") {
      const path = `${Date.now()}-${String(b.navn || "video.mp4").replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const { data, error } = await db.storage.from("annonse-videoer").createSignedUploadUrl(path);
      if (error) throw error;
      return json({ path, url: data.signedUrl });
    }
    if (hva === "til_tiktok") {
      const { data: s, error } = await db.storage.from("annonse-videoer").createSignedUrl(String(b.path), 3600);
      if (error) throw error;
      const v = await tt("/file/video/ad/upload/", null, { advertiser_id: ADV, upload_type: "UPLOAD_BY_URL", video_url: s.signedUrl, file_name: String(b.path).slice(0, 90), auto_bind_enabled: true });
      const vid = (Array.isArray(v) ? v[0] : v).video_id;
      let cover = null;
      for (let i = 0; i < 10 && !cover; i++) {
        const inf = await tt("/file/video/ad/info/", { advertiser_id: ADV, video_ids: [vid] });
        cover = inf.list?.[0]?.video_cover_url || null;
        if (!cover) await new Promise((r) => setTimeout(r, 2000));
      }
      let image_id = null;
      if (cover) {
        const im = await tt("/file/image/ad/upload/", null, { advertiser_id: ADV, upload_type: "UPLOAD_BY_URL", image_url: cover, file_name: "cover-" + vid });
        image_id = im.image_id;
      }
      await db.storage.from("annonse-videoer").remove([String(b.path)]);
      return json({ video_id: vid, image_id });
    }
    if (hva === "lag_annonser") {
      const gid = String(b.adgroup_id);
      const d = await tt("/ad/get/", { advertiser_id: ADV, page_size: 20, filtering: { adgroup_ids: [gid] } });
      const a = (d.list || []).find((x: any) => x.landing_page_url) || (d.list || [])[0];
      if (!a) return json({ feil: "Fant ingen annonse i gruppen å kopiere oppsettet fra." }, 400);
      const laget: string[] = [];
      for (const v of b.videoer || []) {
        const cr: Record<string, unknown> = {
          ad_name: String(v.navn || "CNB video").slice(0, 100), ad_format: "SINGLE_VIDEO",
          video_id: v.video_id, image_ids: v.image_id ? [v.image_id] : undefined,
          ad_text: b.tekst || a.ad_text, call_to_action: a.call_to_action || "SHOP_NOW",
          landing_page_url: b.lenke || a.landing_page_url, identity_id: a.identity_id, identity_type: a.identity_type,
        };
        if (a.identity_authorized_bc_id) cr.identity_authorized_bc_id = a.identity_authorized_bc_id;
        const r = await tt("/ad/create/", null, { advertiser_id: ADV, adgroup_id: gid, operation_status: "DISABLE", creatives: [cr] });
        laget.push(...(r.ad_ids || []));
      }
      const gamle = JSON.parse((await getKv("utkast")) || "[]");
      await setKv("utkast", JSON.stringify(gamle.concat(laget.map((id) => ({ id, gruppe: gid, laget: new Date().toISOString() })))));
      await logg("Utkast laget", { antall: laget.length, gruppe: gid, av: "knapp i appen" });
      return json({ ok: true, ad_ids: laget });
    }
    if (hva === "utkast") {
      const u = JSON.parse((await getKv("utkast")) || "[]");
      if (!u.length) return json({ utkast: [] });
      const d = await tt("/ad/get/", { advertiser_id: ADV, page_size: 100, filtering: { ad_ids: u.map((x: any) => x.id) } });
      const liste = (d.list || []).filter((x: any) => x.operation_status === "DISABLE").map((x: any) => ({ id: x.ad_id, navn: x.ad_name, gruppe: x.adgroup_name, status: x.secondary_status }));
      await setKv("utkast", JSON.stringify(u.filter((x: any) => liste.some((l: any) => l.id === x.id))));
      return json({ utkast: liste });
    }
    if (hva === "publiser") {
      const ids = (b.ad_ids || []).map(String);
      if (!ids.length) return json({ feil: "Ingen annonser valgt" }, 400);
      await tt("/ad/status/update/", null, { advertiser_id: ADV, ad_ids: ids, operation_status: "ENABLE" });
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
