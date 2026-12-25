// Meta Conversions API (CAPI) — Libro 51 Programas (/libro/).
// Solo medición: no toca precio, contenido ni flujo de compra. Inerte sin META_CAPI_TOKEN (no-op limpio).
// Variables del Worker:
//   META_CAPI_TOKEN       (secreto; Events Manager → Configuración → Conversions API). Nunca en el navegador ni en el repo.
//   META_PIXEL_ID         (opcional; por defecto 1375176789691059)
//   META_TEST_EVENT_CODE  (opcional; solo para Events Manager → Test Events. Quitarlo en producción.)
//   META_GRAPH_VERSION    (opcional; por defecto v27.0)
// El navegador (Meta Pixel) manda el mismo event_id → Meta deduplica navegador + servidor.

export const META_PIXEL_ID = "1375176789691059";
export const META_GRAPH_VERSION = "v27.0";
export const LIBRO51_META = Object.freeze({
  content_ids: ["51-programas-edicion-maestra"],
  content_type: "product",
  content_name: "NiuBision: 51 Programas · Edición Maestra",
  value: 32.34,
  currency: "USD"
});
export const LIBRO51_PRODUCT_SLUG = "51-programas-edicion-maestra";
export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

const EVENT_ID_RE = /^[A-Za-z0-9._:-]{8,120}$/;
export const isEventId = (s) => EVENT_ID_RE.test(String(s || ""));
const FBP_RE = /^fb\.[0-2]\.\d{10,16}\.\d{1,24}$/;
const FBC_RE = /^fb\.[0-2]\.\d{10,16}\.[A-Za-z0-9_-]{8,500}$/;
const FBCLID_RE = /^[A-Za-z0-9_-]{8,500}$/;

export function capiEnabled(env) { return !!(env && env.META_CAPI_TOKEN); }
export function pixelId(env) { const p = String((env && env.META_PIXEL_ID) || ""); return /^\d{5,20}$/.test(p) ? p : META_PIXEL_ID; }

// ---- UTM / atribución ----
const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n);
/** UTMs saneadas (texto plano, máx. 100 caracteres c/u; vacías se omiten). */
export function sanitizeUtm(src) {
  const out = {};
  const o = src && typeof src === "object" ? (src.utm && typeof src.utm === "object" ? src.utm : src) : {};
  for (const k of UTM_KEYS) { const v = clean(o[k], 100); if (v) out[k] = v; }
  return out;
}
const slug = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[^a-z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 60);
/** client_reference_id: source-medium-campaign-content-term en slug (solo a-z 0-9 - _), máx. 200; "directo" si no hay UTMs. */
export function clientReferenceId(utm) {
  const u = sanitizeUtm(utm);
  const s = UTM_KEYS.map((k) => slug(u[k])).filter(Boolean).join("-").slice(0, 200).replace(/[-_]+$/g, "");
  return s || "directo";
}

// ---- Cookies de Meta (_fbp / _fbc) ----
export function validFbp(v) { const s = String(v || "").trim(); return FBP_RE.test(s) ? s : ""; }
/** _fbc válido tal cual, o construido desde fbclid (fb.1.<ms>.<fbclid>) cuando no hay cookie. */
export function fbcFrom(fbc, fbclid, nowMs = Date.now()) {
  const c = String(fbc || "").trim();
  if (FBC_RE.test(c)) return c;
  const id = String(fbclid || "").trim();
  return FBCLID_RE.test(id) ? "fb.1." + Math.floor(Number(nowMs) || Date.now()) + "." + id : "";
}
export function sourceUrl(webBase, u) {
  const base = String(webBase || "https://niubision.com").replace(/\/$/, "");
  const s = String(u || "");
  return s.indexOf(base + "/libro") === 0 ? s.slice(0, 1000) : base + "/libro/";
}

// ---- Hash SHA-256 (normalización según Meta) ----
async function sha256Hex(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
export const norm = {
  em: (v) => { const s = String(v || "").trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : ""; },
  ph: (v) => { const d = String(v || "").replace(/\D/g, "").replace(/^0+/, ""); return d.length >= 7 ? d : ""; },
  name: (v) => String(v || "").normalize("NFC").toLowerCase().replace(/[\s\p{P}\p{S}\d]+/gu, ""),
  zp: (v) => String(v || "").toLowerCase().replace(/\s+/g, "").split("-")[0],
  country: (v) => { const s = String(v || "").trim().toLowerCase(); return /^[a-z]{2}$/.test(s) ? s : ""; }
};
/** user_data con datos del cliente hasheados (em, ph, fn, ln, zp, country) desde customer_details de Stripe. */
export async function hashedUserData(details) {
  const d = details || {};
  const parts = String(d.name || "").trim().split(/\s+/).filter(Boolean);
  const raw = {
    em: norm.em(d.email),
    ph: norm.ph(d.phone),
    fn: norm.name(parts[0] || ""),
    ln: norm.name(parts.length > 1 ? parts[parts.length - 1] : ""),
    zp: norm.zp(d.address && d.address.postal_code),
    country: norm.country(d.address && d.address.country)
  };
  const out = {};
  for (const [k, v] of Object.entries(raw)) if (v) out[k] = [await sha256Hex(v)];
  return out;
}

/** Contexto del navegador para CAPI: IP (CF-Connecting-IP), User-Agent, fbp, fbc. */
export function requestContext(req, body, nowMs = Date.now()) {
  const h = (req && req.headers) || new Headers();
  const b = body || {};
  return {
    ip: clean(h.get("cf-connecting-ip") || "", 64),
    ua: clean(h.get("user-agent") || "", 500),
    fbp: validFbp(b.fbp),
    fbc: fbcFrom(b.fbc, b.fbclid, nowMs)
  };
}

export async function buildEvent({ name, eventId, timeMs, url, ctx, details, custom }) {
  const c = ctx || {};
  const user = Object.assign({}, await hashedUserData(details));
  if (c.ip) user.client_ip_address = c.ip;
  if (c.ua) user.client_user_agent = c.ua;
  if (c.fbp) user.fbp = c.fbp;
  if (c.fbc) user.fbc = c.fbc;
  return {
    event_name: name,
    event_time: Math.floor((Number(timeMs) || Date.now()) / 1000),
    event_id: String(eventId),
    action_source: "website",
    event_source_url: url,
    user_data: user,
    custom_data: Object.assign({}, LIBRO51_META, custom || {})
  };
}

/** Envía eventos a la Conversions API. No-op sin META_CAPI_TOKEN. Nunca lanza (no rompe checkout ni webhook). */
export async function sendCapi(env, events, fetcher = fetch) {
  if (!capiEnabled(env)) return { sent: false, skipped: "sin_token" };
  const list = (Array.isArray(events) ? events : [events]).filter(Boolean);
  if (!list.length) return { sent: false, skipped: "vacio" };
  const body = { data: list, access_token: env.META_CAPI_TOKEN };
  const tec = clean(env.META_TEST_EVENT_CODE, 64);
  if (tec) body.test_event_code = tec;
  const ver = /^v\d{2,3}\.\d$/.test(String(env.META_GRAPH_VERSION || "")) ? env.META_GRAPH_VERSION : META_GRAPH_VERSION;
  try {
    const r = await fetcher("https://graph.facebook.com/" + ver + "/" + pixelId(env) + "/events", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const ok = !!(r && r.ok);
    console.log(JSON.stringify({ ev: "meta_capi", events: list.map((e) => e.event_name), ok, status: r && r.status, test: !!tec }));
    return { sent: ok, status: r && r.status };
  } catch (e) {
    console.log(JSON.stringify({ ev: "meta_capi", events: list.map((e) => e.event_name), ok: false, err: String(e && e.message || e).slice(0, 200) }));
    return { sent: false, error: true };
  }
}

// ---- Contexto guardado por sesión de Checkout (para Purchase desde el webhook, que llega desde Stripe) ----
const K = { ctx: (sid) => "metacapi:ctx:" + sid, purchase: (id) => "metacapi:purchase:" + id };
export async function saveCheckoutContext(env, sid, ctx) {
  if (!env || !env.STUDIO || !sid || !ctx) return;
  const keep = { ip: ctx.ip || "", ua: ctx.ua || "", fbp: ctx.fbp || "", fbc: ctx.fbc || "", url: ctx.url || "" };
  await env.STUDIO.put(K.ctx(sid), JSON.stringify(keep), { expirationTtl: 8 * 24 * 3600 });
}
export async function loadCheckoutContext(env, sid) {
  if (!env || !env.STUDIO || !sid) return null;
  try { return JSON.parse((await env.STUDIO.get(K.ctx(sid))) || "null"); } catch (e) { return null; }
}

/**
 * Purchase por CAPI una sola vez por sesión (event_id = ID de la sesión de Checkout cs_...).
 * Guardia en KV metacapi:purchase:{event_id}: recargar la confirmación o reintentos del webhook no duplican.
 */
export async function sendPurchaseOnce(env, session, opts = {}) {
  const fetcher = opts.fetcher || fetch;
  const sid = String((session && session.id) || "");
  if (!capiEnabled(env)) return { sent: false, skipped: "sin_token" };
  if (!sid || !env.STUDIO) return { sent: false, skipped: "sin_sesion" };
  // Compras de prueba (Stripe test) solo van a Meta cuando hay META_TEST_EVENT_CODE (Test Events), nunca como compras reales.
  if (!session.livemode && !env.META_TEST_EVENT_CODE) return { sent: false, skipped: "modo_prueba" };
  const key = K.purchase(sid);
  if (await env.STUDIO.get(key)) return { sent: false, skipped: "ya_enviado" };
  await env.STUDIO.put(key, String(opts.now || Date.now()), { expirationTtl: 30 * 24 * 3600 });
  const saved = (await loadCheckoutContext(env, sid)) || {};
  const amount = Number(session.amount_total) > 0 ? Math.round(Number(session.amount_total)) / 100 : LIBRO51_META.value;
  const ev = await buildEvent({
    name: "Purchase",
    eventId: sid,
    timeMs: opts.now,
    url: saved.url || (String(opts.webBase || "https://niubision.com").replace(/\/$/, "") + "/libro/"),
    ctx: saved,
    details: Object.assign({}, session.customer_details || {}, { email: (session.customer_details && session.customer_details.email) || session.customer_email || "" }),
    custom: { value: amount, currency: String(session.currency || "usd").toUpperCase(), num_items: 1, order_id: sid }
  });
  const r = await sendCapi(env, ev, fetcher);
  if (!r.sent) await env.STUDIO.delete(key).catch(() => {}); // falló: se permite reintento (Meta igual deduplica por event_id)
  return r;
}

/** Corre en segundo plano con ctx.waitUntil si existe; en pruebas (sin ctx) espera el resultado. Nunca lanza. */
export async function defer(execCtx, p) {
  const safe = Promise.resolve(p).catch(() => null);
  if (execCtx && typeof execCtx.waitUntil === "function") { execCtx.waitUntil(safe); return null; }
  return safe;
}
