// Meta Ads en /libro/ (solo medición): Pixel, eventos del navegador, UTMs → Stripe y Conversions API en el Worker.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { libro51CheckoutParams, isLibro51Session, getLibro51Order } from "../cloud/libro51.js";
import { sanitizeUtm, clientReferenceId, fbcFrom, validFbp, hashedUserData, buildEvent, sendCapi, sendPurchaseOnce, requestContext, sourceUrl, defer, META_PIXEL_ID } from "../cloud/metacapi.js";
import { signPayload } from "../cloud/stripe.js";
import worker from "../cloud/worker.js";
const R = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const sha = (s) => createHash("sha256").update(s).digest("hex");

function kv(init) {
  const m = new Map(Object.entries(init || {}));
  return {
    m,
    get: async (k) => (m.has(k) ? m.get(k) : null),
    put: async (k, v) => { m.set(k, v); },
    delete: async (k) => { m.delete(k); },
    list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true })
  };
}
const SID = "cs_live_M3taAds1B2c3D4e5F6g7";
const SID_T = "cs_test_M3taAds1B2c3D4e5F6g7";
const PI = "pi_live_meta123";
const UTM = { utm_source: "meta", utm_medium: "paid_social", utm_campaign: "val_51programas", utm_content: "ang-a-precio-unico", utm_term: "precio unico" };
const session = (extra) => Object.assign({ id: SID, object: "checkout.session", payment_status: "paid", livemode: true, amount_total: 3234, currency: "usd", payment_intent: PI,
  metadata: { product: "51-programas-edicion-maestra", kind: "libro51" }, customer_details: { email: " Comprador@Example.com ", name: "Ana María Prueba", phone: "+1 (787) 555-0101", address: { postal_code: "00612", country: "PR" } } }, extra || {});

// ---------- Página /libro/: Pixel y eventos del navegador (simulados en vm) ----------
const HTML = R("web/libro/index.html");
const scripts = [...HTML.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].filter((m) => !/ld\+json/.test(m[1])).map((m) => m[2]);
const TRACK = scripts.find((s) => s.includes("window.NBL51M ="));
const MAIN = scripts.find((s) => s.includes('getElementById("l51Buy")'));

function page({ search = "", storage, cookie = "_fbp=fb.1.1700000000000.123456789; _fbc=fb.1.1700000000000.IwARabc12345", responses = {} } = {}) {
  const calls = [], fetches = [], listeners = {}, docListeners = {};
  const store = storage || { s: new Map(), l: new Map() };
  const mk = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) });
  const el = (id) => ({ id, hidden: true, disabled: false, href: "#", textContent: "", _h: {}, addEventListener(t, f) { this._h[t] = f; } });
  const els = {};
  const href = "https://niubision.com/libro/" + search;
  const ctx = {
    console, JSON, Date, Math, Number, String, RegExp, URLSearchParams, Promise,
    setTimeout: (f) => setTimeout(f, 0),
    crypto: { randomUUID: () => "uuid-" + (calls.length + fetches.length) + "-" + Math.random().toString(36).slice(2, 8) },
    location: { search, href },
    sessionStorage: mk(store.s), localStorage: mk(store.l),
    fbq: (...a) => calls.push(a),
    fetch: async (u, o) => {
      fetches.push({ u, o, body: o && o.body ? JSON.parse(o.body) : null });
      const key = Object.keys(responses).find((k) => String(u).includes(k));
      let r = key ? responses[key] : { s: 200, j: { ok: true } };
      if (Array.isArray(r)) r = r.length > 1 ? r.shift() : r[0];
      return { ok: r.s >= 200 && r.s < 300, status: r.s, json: async () => r.j };
    },
    document: {
      cookie, readyState: "complete",
      getElementById: (id) => (els[id] = els[id] || el(id)),
      addEventListener: (t, f) => { docListeners[t] = f; }
    },
    addEventListener: (t, f) => { listeners[t] = f; }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const api = (s) => s.replace(/__API_URL__/g, "https://api.test/api");
  vm.runInContext(api(TRACK), ctx);
  vm.runInContext(api(MAIN), ctx);
  const flush = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 1)); };
  const clickWa = (where) => docListeners.click({ target: { closest: (sel) => (sel.includes("wa.me") ? { closest: (s) => (s === where ? {} : null) } : null) } });
  return { ctx, calls, fetches, els, store, flush, clickWa, ev: (name) => calls.filter((c) => c[1] === name) };
}

test("Meta Ads /libro/: Pixel 1375176789691059 instalado una sola vez (init + PageView), sin otros Pixel en el repo", () => {
  assert.equal((HTML.match(/fbq\('init'/g) || []).length, 1, "un solo init");
  assert.equal((HTML.match(/fbq\('track', 'PageView'\)/g) || []).length, 1, "un solo PageView");
  assert.equal((HTML.match(/connect\.facebook\.net\/en_US\/fbevents\.js/g) || []).length, 1);
  assert.match(HTML, /fbq\('init', '1375176789691059'\)/);
  assert.match(HTML, /<noscript><img height="1" width="1" style="display:none" alt="" src="https:\/\/www\.facebook\.com\/tr\?id=1375176789691059&amp;ev=PageView&amp;noscript=1"><\/noscript>/);
  assert.ok(HTML.indexOf("fbevents.js") < HTML.indexOf("</head>"), "Pixel en <head>");
  assert.equal(META_PIXEL_ID, "1375176789691059");
  for (const f of ["web/index.html", "web/terminos.html", "web/privacidad.html", "web/cancelacion.html", "web/404.html", "index.html"]) {
    assert.ok(!/fbevents\.js|fbq\(/.test(R(f)), f + " no lleva Pixel (solo /libro/)");
  }
  for (const s of scripts) assert.doesNotThrow(() => new Function(s));
  // Precio y textos intactos
  assert.match(HTML, /Comprar ahora y descargar · \$32\.34/);
  assert.match(R("scripts/build-split.sh"), /script-src 'self' 'unsafe-inline' https:\/\/static\.cloudflareinsights\.com https:\/\/connect\.facebook\.net;/);
});

test("Meta Ads /libro/: ViewContent al cargar con eventID, mismo event_id al servidor (CAPI) y UTMs + fbclid guardados", async () => {
  const p = page({ search: "?utm_source=meta&utm_medium=paid_social&utm_campaign=val_51programas&utm_content=ang-a-precio-unico&utm_term=precio%20unico&fbclid=IwARxyz98765" });
  await p.flush();
  const vc = p.ev("ViewContent");
  assert.equal(vc.length, 1);
  assert.equal(vc[0][0], "track");
  assert.deepEqual(JSON.parse(JSON.stringify(vc[0][2])), { content_ids: ["51-programas-edicion-maestra"], content_type: "product", content_name: "NiuBision: 51 Programas · Edición Maestra", value: 32.34, currency: "USD" });
  assert.match(vc[0][3].eventID, /^vc\./);
  const f = p.fetches.find((x) => x.u === "https://api.test/api/libro51/event");
  assert.ok(f, "ViewContent también al servidor");
  assert.equal(f.body.event_name, "ViewContent");
  assert.equal(f.body.event_id, vc[0][3].eventID, "deduplicación navegador + servidor");
  assert.equal(f.body.utm_campaign, "val_51programas");
  assert.equal(f.body.fbclid, "IwARxyz98765");
  assert.equal(f.body.fbp, "fb.1.1700000000000.123456789");
  for (const st of [p.store.s, p.store.l]) {
    const a = JSON.parse(st.get("nb_l51_attr"));
    assert.equal(a.utm_source, "meta"); assert.equal(a.utm_term, "precio unico"); assert.equal(a.fbclid, "IwARxyz98765");
  }
  assert.equal(p.ev("Purchase").length, 0); assert.equal(p.ev("InitiateCheckout").length, 0);
});

test("Meta Ads /libro/: clic en comprar = InitiateCheckout antes de Stripe y UTMs persistidas viajan al checkout con el mismo event_id", async () => {
  const first = page({ search: "?utm_source=meta&utm_medium=paid_social&utm_campaign=val_51programas&utm_content=ang-a-precio-unico" });
  await first.flush();
  // Navega sin UTMs (recarga / vuelve más tarde): se usan las guardadas.
  const p = page({ storage: { s: new Map(), l: first.store.l }, responses: { "/libro51/checkout": { s: 200, j: { ok: true, url: "https://checkout.stripe.com/c/pay/x" } } } });
  await p.flush();
  p.els.l51Buy._h.click();
  const ic = p.ev("InitiateCheckout");
  assert.equal(ic.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(ic[0][2])), { value: 32.34, currency: "USD", content_ids: ["51-programas-edicion-maestra"], content_type: "product", num_items: 1 });
  const co = p.fetches.find((x) => x.u === "https://api.test/api/libro51/checkout");
  assert.ok(p.calls.indexOf(ic[0]) >= 0 && co, "IC se dispara y luego se crea la sesión");
  assert.equal(co.body.event_id, ic[0][3].eventID);
  assert.equal(co.body.utm_source, "meta"); assert.equal(co.body.utm_medium, "paid_social"); assert.equal(co.body.utm_campaign, "val_51programas"); assert.equal(co.body.utm_content, "ang-a-precio-unico");
  assert.equal(co.body.fbc, "fb.1.1700000000000.IwARabc12345");
  assert.equal(co.body.event_source_url, "https://niubision.com/libro/");
  await p.flush();
  assert.equal(p.ctx.location.href, "https://checkout.stripe.com/c/pay/x", "el flujo de compra sigue igual");
  assert.equal(p.ev("Purchase").length, 0, "InitiateCheckout no es Purchase");
});

test("Meta Ads /libro/: WhatsApp (ATH Móvil / PayPal) = evento personalizado WhatsAppClick, nunca Purchase ni InitiateCheckout", async () => {
  const p = page();
  await p.flush();
  p.clickWa("#comprar");
  const w = p.calls.filter((c) => c[0] === "trackCustom");
  assert.equal(w.length, 1);
  assert.equal(w[0][1], "WhatsAppClick");
  assert.equal(w[0][2].value, 32.34); assert.equal(w[0][2].currency, "USD"); assert.equal(w[0][2].placement, "comprar");
  assert.equal(p.ev("Purchase").length, 0); assert.equal(p.ev("InitiateCheckout").length, 0);
  assert.match(HTML, /https:\/\/wa\.me\/17874544038">787-454-4038<\/a>\./, "enlace de WhatsApp intacto");
});

test("Meta Ads /libro/: Purchase solo con la respuesta verificada del servidor (event_id = sesión cs_) y recargar no lo duplica", async () => {
  const search = "?libro51=ok&session_id=" + SID_T;
  const verified = { s: 200, j: { ok: true, email: "c•••@example.com", downloads: { zip: "z", app: "a", tracker: "t" }, purchase: { event_id: SID_T, value: 32.34, currency: "USD", content_ids: ["51-programas-edicion-maestra"], num_items: 1 } } };
  // 1) Llegar a la URL de éxito con pago pendiente: NO hay Purchase.
  const pend = page({ search, responses: { "/libro51/order": [{ s: 202, j: { ok: false, pending: true } }] } });
  await pend.flush(80);
  assert.equal(pend.ev("Purchase").length, 0, "la URL de éxito sola no dispara Purchase");
  assert.equal(pend.ev("ViewContent").length, 0, "el regreso de Stripe no cuenta como ViewContent");
  // 2) Respuesta 200 sin purchase verificado (p. ej. servidor viejo): NO hay Purchase.
  const nop = page({ search, responses: { "/libro51/order": { s: 200, j: { ok: true, downloads: { zip: "z", app: "a", tracker: "t" } } } } });
  await nop.flush();
  assert.equal(nop.ev("Purchase").length, 0);
  // 3) Pendiente y luego verificado: un Purchase con eventID = cs_...
  const storage = { s: new Map(), l: new Map() };
  const p = page({ search, storage, responses: { "/libro51/order": [{ s: 202, j: { pending: true } }, verified] } });
  await p.flush(60);
  const pu = p.ev("Purchase");
  assert.equal(pu.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(pu[0][2])), { value: 32.34, currency: "USD", content_ids: ["51-programas-edicion-maestra"], content_type: "product", content_name: "NiuBision: 51 Programas · Edición Maestra", num_items: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(pu[0][3])), { eventID: SID_T });
  assert.equal(p.els.l51OkActions.hidden, false, "las descargas siguen apareciendo");
  // 4) Recarga de la confirmación (misma memoria del navegador): sin segundo Purchase.
  const again = page({ search, storage, responses: { "/libro51/order": verified } });
  await again.flush();
  assert.equal(again.ev("Purchase").length, 0, "recargar no duplica Purchase");
  assert.equal(again.els.l51OkActions.hidden, false);
  // 5) event_id que no es una sesión de Stripe: ignorado.
  assert.equal(again.ctx.NBL51M.purchase({ event_id: "x" }), false);
});

// ---------- UTMs → Stripe ----------
test("Meta Ads UTMs: saneado y client_reference_id (slug a-z0-9-_, máx. 200, respaldo 'directo')", () => {
  assert.equal(clientReferenceId(UTM), "meta-paid_social-val_51programas-ang-a-precio-unico-precio-unico");
  assert.equal(clientReferenceId({ utm_source: "meta", utm_medium: "paid_social", utm_campaign: "val_51programas", utm_content: "ang-a-precio-unico" }), "meta-paid_social-val_51programas-ang-a-precio-unico");
  assert.equal(clientReferenceId({}), "directo");
  assert.equal(clientReferenceId({ utm_campaign: "Campaña Ñandú <script>" }), "campana-nandu-script");
  const long = clientReferenceId({ utm_source: "x".repeat(300), utm_medium: "y".repeat(300), utm_campaign: "z".repeat(300), utm_content: "w".repeat(300), utm_term: "v".repeat(300) });
  assert.ok(long.length <= 200); assert.match(long, /^[A-Za-z0-9_-]+$/);
  for (const s of [clientReferenceId({ utm_source: "!!!", utm_term: "ok" }), clientReferenceId({ utm_source: "a b/c?d=e&f" })]) assert.match(s, /^[a-z0-9_-]{1,200}$/);
  const u = sanitizeUtm({ utm_source: " meta\n", utm_medium: "", utm_campaign: "c".repeat(150), other: "x" });
  assert.deepEqual(Object.keys(u), ["utm_source", "utm_campaign"]);
  assert.equal(u.utm_source, "meta"); assert.equal(u.utm_campaign.length, 100);
});

test("Meta Ads UTMs: Checkout Session lleva client_reference_id + metadata y payment_intent_data.metadata (product, kind, UTMs) sin cambiar precio", () => {
  const p = libro51CheckoutParams({}, Object.assign({ amount: 1, event_id: "ic.abc12345", fbp: "fb.1.1.1" }, UTM));
  const meta = { product: "51-programas-edicion-maestra", kind: "libro51", ...UTM };
  assert.deepEqual(p.metadata, meta);
  assert.deepEqual(p.payment_intent_data.metadata, meta);
  assert.equal(p.client_reference_id, "meta-paid_social-val_51programas-ang-a-precio-unico-precio-unico");
  assert.equal(p["line_items[0]"].price_data.unit_amount, 3234, "el precio sigue fijo en el servidor");
  assert.equal(p.success_url, "https://niubision.com/libro/?libro51=ok&session_id={CHECKOUT_SESSION_ID}");
  assert.ok(isLibro51Session({ metadata: meta }), "webhook/entrega/reembolso siguen reconociendo la compra");
  assert.ok(isLibro51Session({ metadata: { product: "libro51" } }), "compras anteriores también");
  assert.ok(isLibro51Session({ metadata: { product: "51-programas-edicion-maestra" } }));
  assert.ok(!isLibro51Session({ metadata: { product: "reto21", kind: "reto21" } }));
});

// ---------- Conversions API ----------
test("Meta CAPI: SHA-256 normalizado (em, ph, fn, ln, zp, country), fbp/fbc, IP y User-Agent", async () => {
  const u = await hashedUserData(session().customer_details);
  assert.deepEqual(u.em, [sha("comprador@example.com")]);
  assert.deepEqual(u.ph, [sha("17875550101")]);
  assert.deepEqual(u.fn, [sha("ana")]);
  assert.deepEqual(u.ln, [sha("prueba")]);
  assert.deepEqual(u.zp, [sha("00612")]);
  assert.deepEqual(u.country, [sha("pr")]);
  assert.deepEqual(await hashedUserData({ email: "no-es-correo" }), {});
  assert.equal(fbcFrom("fb.1.1700000000000.IwARabc12345", "zzz"), "fb.1.1700000000000.IwARabc12345");
  assert.equal(fbcFrom("", "IwARxyz98765", 1700000000123), "fb.1.1700000000123.IwARxyz98765", "fbc desde fbclid");
  assert.equal(fbcFrom("basura", ""), "");
  assert.equal(validFbp("fb.1.1700000000000.123456789"), "fb.1.1700000000000.123456789");
  assert.equal(validFbp("<x>"), "");
  const req = new Request("https://x/", { headers: { "cf-connecting-ip": "203.0.113.9", "user-agent": "UA/1.0" } });
  const c = requestContext(req, { fbp: "fb.1.1700000000000.123456789", fbclid: "IwARxyz98765" }, 1700000000999);
  assert.deepEqual(c, { ip: "203.0.113.9", ua: "UA/1.0", fbp: "fb.1.1700000000000.123456789", fbc: "fb.1.1700000000999.IwARxyz98765" });
  const ev = await buildEvent({ name: "ViewContent", eventId: "vc.abc12345", timeMs: 1700000000999, url: "https://niubision.com/libro/", ctx: c });
  assert.equal(ev.event_time, 1700000000); assert.equal(ev.event_id, "vc.abc12345"); assert.equal(ev.action_source, "website");
  assert.equal(ev.user_data.client_ip_address, "203.0.113.9"); assert.equal(ev.user_data.client_user_agent, "UA/1.0");
  assert.equal(ev.user_data.fbp, "fb.1.1700000000000.123456789"); assert.equal(ev.user_data.fbc, "fb.1.1700000000999.IwARxyz98765");
  assert.deepEqual(ev.custom_data.content_ids, ["51-programas-edicion-maestra"]); assert.equal(ev.custom_data.value, 32.34); assert.equal(ev.custom_data.currency, "USD");
  assert.equal(sourceUrl("https://niubision.com", "https://evil.example/libro/"), "https://niubision.com/libro/");
  assert.equal(sourceUrl("https://niubision.com", "https://niubision.com/libro/?utm_source=meta"), "https://niubision.com/libro/?utm_source=meta");
});

test("Meta CAPI: no-op limpio sin META_CAPI_TOKEN; test_event_code solo si está configurado; token nunca en la URL", async () => {
  let n = 0; const none = async () => { n++; return new Response("{}"); };
  assert.deepEqual(await sendCapi({}, { event_name: "ViewContent" }, none), { sent: false, skipped: "sin_token" });
  assert.equal(n, 0);
  const seen = []; const f = async (u, o) => { seen.push({ u, b: JSON.parse(o.body) }); return new Response("{}", { status: 200 }); };
  await sendCapi({ META_CAPI_TOKEN: "tok_123" }, { event_name: "ViewContent", event_id: "vc.1" }, f);
  assert.equal(seen[0].u, "https://graph.facebook.com/v27.0/1375176789691059/events");
  assert.ok(!("test_event_code" in seen[0].b), "sin test_event_code por defecto");
  assert.equal(seen[0].b.access_token, "tok_123"); assert.ok(!seen[0].u.includes("tok_123"));
  assert.equal(seen[0].b.data[0].event_id, "vc.1");
  await sendCapi({ META_CAPI_TOKEN: "tok_123", META_TEST_EVENT_CODE: "TEST123", META_PIXEL_ID: "999999999" }, { event_name: "ViewContent" }, f);
  assert.equal(seen[1].b.test_event_code, "TEST123"); assert.equal(seen[1].u, "https://graph.facebook.com/v27.0/999999999/events");
  const bad = await sendCapi({ META_CAPI_TOKEN: "t" }, { event_name: "X" }, async () => { throw new Error("red"); });
  assert.equal(bad.sent, false, "un fallo de red no lanza");
  let waited = null; await defer({ waitUntil: (p) => { waited = p; } }, Promise.reject(new Error("x")));
  assert.ok(waited instanceof Promise, "usa ctx.waitUntil cuando existe");
});

test("Meta CAPI: Purchase una sola vez por sesión (guardia KV), event_id = cs_, datos hasheados y contexto del checkout", async () => {
  const STUDIO = kv({ ["metacapi:ctx:" + SID]: JSON.stringify({ ip: "203.0.113.9", ua: "UA/1.0", fbp: "fb.1.1700000000000.123456789", fbc: "fb.1.1700000000000.IwARabc12345", url: "https://niubision.com/libro/?utm_source=meta" }) });
  const sent = []; const f = async (u, o) => { sent.push(JSON.parse(o.body)); return new Response("{}", { status: 200 }); };
  const env = { STUDIO, META_CAPI_TOKEN: "tok" };
  assert.equal((await sendPurchaseOnce(env, session(), { fetcher: f })).sent, true);
  assert.equal((await sendPurchaseOnce(env, session(), { fetcher: f })).skipped, "ya_enviado");
  assert.equal(sent.length, 1);
  const e = sent[0].data[0];
  assert.equal(e.event_name, "Purchase"); assert.equal(e.event_id, SID);
  assert.deepEqual(e.custom_data, { content_ids: ["51-programas-edicion-maestra"], content_type: "product", content_name: "NiuBision: 51 Programas · Edición Maestra", value: 32.34, currency: "USD", num_items: 1, order_id: SID });
  assert.equal(e.user_data.client_ip_address, "203.0.113.9"); assert.equal(e.user_data.fbc, "fb.1.1700000000000.IwARabc12345");
  assert.deepEqual(e.user_data.em, [sha("comprador@example.com")]);
  assert.equal(e.event_source_url, "https://niubision.com/libro/?utm_source=meta");
  // Fallo en Meta: se libera la guardia para reintentar.
  const env2 = { STUDIO: kv(), META_CAPI_TOKEN: "tok" };
  await sendPurchaseOnce(env2, session(), { fetcher: async () => new Response("{}", { status: 500 }) });
  assert.equal(await env2.STUDIO.get("metacapi:purchase:" + SID), null);
  // Stripe en modo prueba: no se manda como compra real salvo con META_TEST_EVENT_CODE.
  assert.equal((await sendPurchaseOnce({ STUDIO: kv(), META_CAPI_TOKEN: "tok" }, session({ id: SID_T, livemode: false }), { fetcher: f })).skipped, "modo_prueba");
  assert.equal((await sendPurchaseOnce({ STUDIO: kv(), META_CAPI_TOKEN: "tok", META_TEST_EVENT_CODE: "TEST1" }, session({ id: SID_T, livemode: false }), { fetcher: f })).sent, true);
  assert.equal((await sendPurchaseOnce({ STUDIO: kv() }, session(), { fetcher: f })).skipped, "sin_token");
});

// ---------- Worker de punta a punta ----------
async function hook(env, ev) {
  const raw = JSON.stringify(ev);
  const sig = await signPayload(env.STRIPE_WEBHOOK_SECRET, raw);
  return worker.fetch(new Request("https://x/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": sig }, body: raw }), env, {});
}
function net() {
  const log = { stripe: [], meta: [], mail: [] }; let remote = null;
  const f = async (u, o) => {
    u = String(u);
    if (u.startsWith("https://api.stripe.com/")) {
      if (o && o.method === "POST") { log.stripe.push(new URLSearchParams(o.body)); return Response.json({ id: SID_T, url: "https://checkout.stripe.com/c/pay/x" }); }
      return Response.json(remote);
    }
    if (u.startsWith("https://graph.facebook.com/")) { log.meta.push(JSON.parse(o.body)); return new Response("{}", { status: 200 }); }
    log.mail.push(u); return new Response("{}", { status: 200 });
  };
  return { log, f, set: (s) => { remote = s; } };
}

test("Worker: POST /api/libro51/checkout manda UTMs a Stripe (client_reference_id + metadata) y CAPI InitiateCheckout con el event_id del navegador", async () => {
  const n = net(); const realFetch = globalThis.fetch; globalThis.fetch = n.f;
  const STUDIO = kv();
  const call = (env, body) => worker.fetch(new Request("https://api.niubision.com/api/libro51/checkout", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.9", "user-agent": "UA/1.0" }, body: JSON.stringify(body) }), env, {});
  const body = Object.assign({ event_id: "ic.abc12345", fbp: "fb.1.1700000000000.123456789", fbclid: "IwARxyz98765", event_source_url: "https://niubision.com/libro/?utm_source=meta" }, UTM);
  try {
    // Sin token: checkout normal, sin llamadas a Meta.
    const r0 = await call({ STUDIO, STRIPE_SECRET_KEY: "sk_test_x" }, body);
    assert.equal(r0.status, 200); assert.equal((await r0.json()).url, "https://checkout.stripe.com/c/pay/x");
    assert.equal(n.log.meta.length, 0);
    const s = n.log.stripe[0];
    assert.equal(s.get("client_reference_id"), "meta-paid_social-val_51programas-ang-a-precio-unico-precio-unico");
    for (const pre of ["metadata", "payment_intent_data[metadata]"]) {
      assert.equal(s.get(pre + "[product]"), "51-programas-edicion-maestra");
      assert.equal(s.get(pre + "[kind]"), "libro51");
      for (const [k, v] of Object.entries(UTM)) assert.equal(s.get(pre + "[" + k + "]"), v);
    }
    assert.equal(s.get("line_items[0][price_data][unit_amount]"), "3234");
    assert.equal(s.get("metadata[fbp]"), null, "cookies de Meta no van a Stripe");
    // Con token + Test Events: IC por CAPI con el mismo event_id; contexto guardado para el Purchase del webhook.
    const env = { STUDIO, STRIPE_SECRET_KEY: "sk_test_x", META_CAPI_TOKEN: "tok", META_TEST_EVENT_CODE: "TEST1" };
    assert.equal((await call(env, body)).status, 200);
    assert.equal(n.log.meta.length, 1);
    const e = n.log.meta[0].data[0];
    assert.equal(e.event_name, "InitiateCheckout"); assert.equal(e.event_id, "ic.abc12345");
    assert.equal(e.custom_data.num_items, 1); assert.equal(e.custom_data.value, 32.34);
    assert.equal(e.user_data.client_ip_address, "203.0.113.9"); assert.equal(e.user_data.fbc.endsWith(".IwARxyz98765"), true);
    assert.equal(n.log.meta[0].test_event_code, "TEST1");
    const saved = JSON.parse(await STUDIO.get("metacapi:ctx:" + SID_T));
    assert.equal(saved.fbp, "fb.1.1700000000000.123456789"); assert.equal(saved.url, "https://niubision.com/libro/?utm_source=meta");
    // Stripe de prueba sin META_TEST_EVENT_CODE: no ensucia el Pixel real.
    const before = n.log.meta.length;
    assert.equal((await call({ STUDIO, STRIPE_SECRET_KEY: "sk_test_x", META_CAPI_TOKEN: "tok" }, body)).status, 200);
    assert.equal(n.log.meta.length, before);
  } finally { globalThis.fetch = realFetch; }
});

test("Worker: POST /api/libro51/event (ViewContent CAPI) valida el evento y no hace nada sin token", async () => {
  const n = net(); const realFetch = globalThis.fetch; globalThis.fetch = n.f;
  const call = (env, body) => worker.fetch(new Request("https://api.niubision.com/api/libro51/event", { method: "POST", body: JSON.stringify(body) }), env, {});
  try {
    assert.equal((await call({ STUDIO: kv() }, { event_name: "Purchase", event_id: "vc.abc12345" })).status, 400, "solo ViewContent");
    assert.equal((await call({ STUDIO: kv() }, { event_name: "ViewContent", event_id: "x" })).status, 400);
    assert.deepEqual(await (await call({ STUDIO: kv() }, { event_name: "ViewContent", event_id: "vc.abc12345" })).json(), { ok: true, capi: false });
    const r = await call({ STUDIO: kv(), META_CAPI_TOKEN: "tok", META_TEST_EVENT_CODE: "T1" }, { event_name: "ViewContent", event_id: "vc.abc12345", event_source_url: "https://niubision.com/libro/" });
    assert.deepEqual(await r.json(), { ok: true, capi: true });
    assert.equal(n.log.meta[0].data[0].event_name, "ViewContent"); assert.equal(n.log.meta[0].data[0].event_id, "vc.abc12345");
  } finally { globalThis.fetch = realFetch; }
});

test("Worker: GET /api/libro51/order devuelve purchase.event_id solo con pago verificado; webhook + recargas = 1 Purchase CAPI", async () => {
  const n = net(); const realFetch = globalThis.fetch; globalThis.fetch = n.f;
  const STUDIO = kv(); const env = { STUDIO, STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_t", META_CAPI_TOKEN: "tok", META_TEST_EVENT_CODE: "T1" };
  const get = () => worker.fetch(new Request("https://api.niubision.com/api/libro51/order?session_id=" + SID_T), env, {});
  const ts = session({ id: SID_T, livemode: false, payment_intent: "pi_test_meta1" });
  try {
    n.set(Object.assign({}, ts, { payment_status: "unpaid" }));
    const a = await get();
    assert.equal(a.status, 202); assert.ok(!("purchase" in (await a.json())), "pendiente: sin purchase");
    assert.equal(n.log.meta.length, 0);
    n.set(ts);
    const b = await get(); const j = await b.json();
    assert.equal(b.status, 200);
    assert.deepEqual(j.purchase, { event_id: SID_T, value: 32.34, currency: "USD", content_ids: ["51-programas-edicion-maestra"], content_type: "product", content_name: "NiuBision: 51 Programas · Edición Maestra", num_items: 1 });
    assert.equal(Object.keys(j.downloads).length, 3, "entrega intacta");
    for (let i = 0; i < 3; i++) assert.equal((await (await get()).json()).purchase.event_id, SID_T);
    await hook(env, { id: "evt_meta1", type: "checkout.session.completed", livemode: false, data: { object: ts } });
    await hook(env, { id: "evt_meta2", type: "checkout.session.async_payment_succeeded", livemode: false, data: { object: ts } });
    const purchases = n.log.meta.filter((m) => m.data[0].event_name === "Purchase");
    assert.equal(purchases.length, 1, "un solo Purchase por CAPI");
    assert.equal(purchases[0].data[0].event_id, SID_T);
    assert.equal(n.log.mail.filter((u) => u === "https://api.resend.com/emails").length, 0, "sin RESEND_API_KEY no hay correo (igual que antes)");
    const order = await getLibro51Order(env, SID_T);
    assert.equal(order.revoked, false); assert.equal(order.amount, "32.34");
    // Reembolso total: 410, sin purchase.
    await hook(env, { id: "evt_meta3", type: "charge.refunded", livemode: false, data: { object: { payment_intent: "pi_test_meta1", refunded: true, metadata: { product: "51-programas-edicion-maestra", kind: "libro51" } } } });
    const c = await get();
    assert.equal(c.status, 410); assert.ok(!("purchase" in (await c.json())));
  } finally { globalThis.fetch = realFetch; }
});

test("Worker: webhook de Stripe primero (antes de volver a /libro/) también manda Purchase CAPI una sola vez y el Reto 21 no se toca", async () => {
  const n = net(); const realFetch = globalThis.fetch; globalThis.fetch = n.f;
  const env = { STUDIO: kv(), STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_t", META_CAPI_TOKEN: "tok", META_TEST_EVENT_CODE: "T1" };
  const ts = session({ id: SID_T, livemode: false });
  try {
    const r = await hook(env, { id: "evt_w1", type: "checkout.session.completed", livemode: false, data: { object: ts } });
    assert.deepEqual(await r.json(), { ok: true, libro51: true, created: true });
    await hook(env, { id: "evt_w2", type: "checkout.session.completed", livemode: false, data: { object: ts } });
    assert.equal(n.log.meta.filter((m) => m.data[0].event_name === "Purchase").length, 1);
    const reto = await hook(env, { id: "evt_r1", type: "checkout.session.completed", livemode: false, data: { object: session({ id: "cs_test_Ret0aB1c2D3e4F5g6H7", livemode: false, metadata: { product: "reto21", kind: "reto21" } }) } });
    assert.equal((await reto.json()).reto21, true);
    assert.equal(n.log.meta.filter((m) => m.data[0].event_name === "Purchase").length, 1, "el Reto 21 no manda eventos de Meta");
  } finally { globalThis.fetch = realFetch; }
});
