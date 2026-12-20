import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { LIBRO51, LIBRO51_FILES, libro51CheckoutParams, createLibro51Checkout, upsertPaidLibro51Order, getLibro51Order, sendLibro51Delivery, renderLibro51Email, revokeLibro51Order, downloadLibro51File, runLibro51Retries, LIBRO51_EMAIL_HTML } from "../cloud/libro51.js";
import { signPayload } from "../cloud/stripe.js";
import worker from "../cloud/worker.js";
const R = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

function kv(init) {
  const m = new Map(Object.entries(init || {}));
  return {
    m,
    get: async (k, o) => { const v = m.get(k); if (v == null) return null; if (o && o.type === "arrayBuffer") return typeof v === "string" ? new TextEncoder().encode(v).buffer : v; return v; },
    put: async (k, v) => { m.set(k, v); },
    delete: async (k) => { m.delete(k); },
    list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true })
  };
}
const SID = "cs_test_L51a1B2c3D4e5F6g7H8i9";
const PI = "pi_test_libro51abc";
const session = (extra) => Object.assign({ id: SID, object: "checkout.session", payment_status: "paid", livemode: false, amount_total: 3234, payment_intent: PI, metadata: { product: "libro51", kind: "libro51" }, customer_details: { email: "comprador@example.com", name: "Ana Prueba" } }, extra || {});
const ASSETS = {
  "asset:libro51:completo.zip": "PK-zip", "asset:libro51:carta.pdf": "%PDF-carta", "asset:libro51:movil.pdf": "%PDF-movil",
  "asset:libro51:app.html": "<!doctype html>app", "asset:libro51:tracker.xlsx": "PK-xlsx"
};
function mailer(status = 200) { const sent = []; const f = async (u, o) => { sent.push({ u, h: o.headers, b: JSON.parse(o.body) }); return new Response("{}", { status }); }; return { sent, f }; }
async function hook(env, ev) {
  const raw = JSON.stringify(ev);
  const sig = await signPayload(env.STRIPE_WEBHOOK_SECRET, raw);
  return worker.fetch(new Request("https://x/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": sig }, body: raw }), env, {});
}
const get = (env, path) => worker.fetch(new Request("https://api.niubision.com" + path), env, {});

test("Libro51: precio 3234 centavos ($32.34 = $29 + IVU 11.5 %) y parámetros de Stripe Checkout", async () => {
  assert.equal(LIBRO51.cents, 3234);
  assert.equal(Math.round(2900 * 1.115), 3234);
  const p = libro51CheckoutParams({}, { email: "a@b.co", amount: 1 });
  assert.equal(p.mode, "payment");
  assert.equal(p.locale, "es");
  assert.equal(p.customer_creation, "if_required");
  assert.equal(p.submit_type, "pay");
  assert.equal(p["line_items[0]"].price_data.unit_amount, 3234, "el cliente no fija el precio");
  assert.equal(p["line_items[0]"].price_data.currency, "usd");
  assert.match(p["line_items[0]"].price_data.product_data.description, /32\.34 USD total/);
  assert.deepEqual(p.metadata, { product: "libro51", kind: "libro51" });
  assert.deepEqual(p.payment_intent_data.metadata, { product: "libro51", kind: "libro51" });
  assert.equal(p.payment_intent_data.description, LIBRO51.name);
  assert.equal(p.success_url, "https://niubision.com/libro/?libro51=ok&session_id={CHECKOUT_SESSION_ID}");
  assert.equal(p.cancel_url, "https://niubision.com/libro/#comprar");
  assert.equal(p.customer_email, "a@b.co");
  assert.equal(libro51CheckoutParams({ WEB_URL: "https://feat-libro51-checkout.niubision-web.pages.dev/" }, {}).success_url, "https://feat-libro51-checkout.niubision-web.pages.dev/libro/?libro51=ok&session_id={CHECKOUT_SESSION_ID}");
  assert.equal(libro51CheckoutParams({ STRIPE_PRICES: '{"libro51":"price_123"}' }, {})["line_items[0]"].price, "price_123");
  let body; const f = async (u, o) => { body = new URLSearchParams(o.body); return Response.json({ id: SID, url: "https://checkout.stripe.com/c/pay/x" }); };
  const r = await createLibro51Checkout({ STRIPE_SECRET_KEY: "sk_test_x" }, {}, f);
  assert.equal(r.amount, "32.34");
  assert.equal(body.get("line_items[0][price_data][unit_amount]"), "3234");
  assert.equal(body.get("payment_intent_data[metadata][product]"), "libro51");
  assert.equal(body.get("success_url"), "https://niubision.com/libro/?libro51=ok&session_id={CHECKOUT_SESSION_ID}");
});

test("Libro51: POST /api/libro51/checkout inerte sin Stripe, rechaza llave live sin OK y devuelve la URL en modo prueba", async () => {
  const env = { STUDIO: kv() };
  const call = (e) => worker.fetch(new Request("https://x/api/libro51/checkout", { method: "POST", body: "{}" }), e, {});
  assert.equal((await call(env)).status, 501);
  assert.equal((await call({ ...env, STRIPE_SECRET_KEY: "rk_live_x" })).status, 400);
  const realFetch = globalThis.fetch; let body;
  globalThis.fetch = async (u, o) => { body = new URLSearchParams(o.body); return Response.json({ id: SID, url: "https://checkout.stripe.com/c/pay/x" }); };
  try {
    const r = await call({ ...env, STRIPE_SECRET_KEY: "sk_test_x" });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.url, "https://checkout.stripe.com/c/pay/x");
    assert.equal(j.amount, "32.34");
    assert.equal(body.get("metadata[kind]"), "libro51");
  } finally { globalThis.fetch = realFetch; }
});

test("Libro51: webhook crea la orden una vez, manda un solo correo y GET order devuelve los 5 enlaces", async () => {
  const STUDIO = kv(ASSETS); const env = { STUDIO, STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_t", RESEND_API_KEY: "re_test" };
  const realFetch = globalThis.fetch; const m = mailer(); globalThis.fetch = m.f;
  try {
    const r1 = await hook(env, { id: "evt_l1", type: "checkout.session.completed", livemode: false, data: { object: session() } });
    assert.equal(r1.status, 200); assert.deepEqual(await r1.json(), { ok: true, libro51: true, created: true });
    const r2 = await hook(env, { id: "evt_l1", type: "checkout.session.completed", livemode: false, data: { object: session() } });
    assert.equal((await r2.json()).duplicate, true);
    const r3 = await hook(env, { id: "evt_l2", type: "checkout.session.completed", livemode: false, data: { object: session() } });
    assert.equal((await r3.json()).created, false);
    const mails = m.sent.filter((x) => x.u === "https://api.resend.com/emails");
    assert.equal(mails.length, 1, "un solo correo de entrega");
    const order = await getLibro51Order(env, SID);
    assert.equal(order.amount, "32.34");
    assert.equal(order.paymentIntent, PI);
    assert.equal(order.revoked, false);
    assert.ok(order.sent.delivery > 0);
    assert.match(order.token, /^[a-f0-9]{64}$/);
    assert.equal(await STUDIO.get("libro51:tok:" + order.token), SID);
    assert.equal(await STUDIO.get("libro51:pi:" + PI), SID);

    const o = await get(env, "/api/libro51/order?session_id=" + SID);
    assert.equal(o.status, 200);
    const j = await o.json();
    assert.deepEqual(Object.keys(j.downloads).sort(), ["app", "carta", "movil", "tracker", "zip"]);
    for (const [k, u] of Object.entries(j.downloads)) assert.equal(u, "https://api.niubision.com/api/libro51/download?token=" + order.token + "&file=" + k);
    assert.equal(j.email, "c•••@example.com", "el correo sale enmascarado");
    assert.equal((await get(env, "/api/libro51/order?session_id=malo")).status, 400);
  } finally { globalThis.fetch = realFetch; }
});

test("Libro51: sesión libro51 no pagada todavía se ignora; el Reto 21 días sigue su propio camino", async () => {
  const env = { STUDIO: kv(ASSETS), STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_t" };
  const r = await hook(env, { id: "evt_u1", type: "checkout.session.completed", livemode: false, data: { object: session({ payment_status: "unpaid" }) } });
  assert.equal((await r.json()).ignored, "checkout.session.completed");
  assert.equal(await getLibro51Order(env, SID), null);
});

test("Libro51: página de gracias verifica con Stripe si el webhook no ha llegado (202 pendiente, 200 pagado, 404 ajena)", async () => {
  const STUDIO = kv(ASSETS); const env = { STUDIO, STRIPE_SECRET_KEY: "sk_test_x", RESEND_API_KEY: "re_test" };
  const realFetch = globalThis.fetch; const m = mailer(); let remote = session({ payment_status: "unpaid" });
  globalThis.fetch = async (u, o) => String(u).startsWith("https://api.stripe.com/") ? Response.json(remote) : m.f(u, o);
  try {
    const a = await get(env, "/api/libro51/order?session_id=" + SID);
    assert.equal(a.status, 202); assert.equal((await a.json()).pending, true);
    remote = session({ metadata: { product: "reto21" } });
    assert.equal((await get(env, "/api/libro51/order?session_id=" + SID)).status, 404);
    remote = session({ livemode: true });
    assert.equal((await get(env, "/api/libro51/order?session_id=" + SID)).status, 404, "sesión live con llave de prueba");
    remote = session();
    const b = await get(env, "/api/libro51/order?session_id=" + SID);
    assert.equal(b.status, 200);
    assert.equal(Object.keys((await b.json()).downloads).length, 5);
    assert.equal(m.sent.filter((x) => x.u === "https://api.resend.com/emails").length, 1);
  } finally { globalThis.fetch = realFetch; }
});

test("Libro51: descarga con token válido = 200 con Content-Type y Content-Disposition correctos; cuenta descargas; token inválido = 404", async () => {
  const STUDIO = kv(ASSETS); const env = { STUDIO };
  const { order } = await upsertPaidLibro51Order(env, session());
  const expect = {
    zip: ["application/zip", "NiuBision-51-Programas-Completo.zip", "PK-zip"],
    carta: ["application/pdf", "NiuBision-51-Programas.pdf", "%PDF-carta"],
    movil: ["application/pdf", "NiuBision-51-Programas-movil.pdf", "%PDF-movil"],
    app: ["text/html; charset=utf-8", "NiuBision-51-Programas-app.html", "<!doctype html>app"],
    tracker: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "NiuBision-Registro-Sobrecarga-Progresiva.xlsx", "PK-xlsx"]
  };
  for (const [f, [ct, name, body]] of Object.entries(expect)) {
    const r = await get(env, "/api/libro51/download?token=" + order.token + "&file=" + f);
    assert.equal(r.status, 200, f);
    assert.equal(r.headers.get("content-type"), ct, f);
    assert.equal(r.headers.get("content-disposition"), 'attachment; filename="' + name + '"', f);
    assert.equal(r.headers.get("cache-control"), "private, no-store");
    assert.equal(await r.text(), body, f);
  }
  assert.equal((await getLibro51Order(env, SID)).downloads, 5);
  const bad = "0".repeat(64);
  for (const q of ["token=" + bad + "&file=zip", "token=abc&file=zip", "token=" + order.token + "&file=otro", "token=" + order.token + "&file=__proto__", "token=" + order.token]) {
    const r = await get(env, "/api/libro51/download?" + q);
    assert.equal(r.status, 404, q);
    assert.equal((await r.json()).error, "enlace_invalido");
  }
  // token del Reto 21 días no abre el libro
  await STUDIO.put("reto21:tok:" + "1".repeat(64), SID);
  assert.equal((await get(env, "/api/libro51/download?token=" + "1".repeat(64) + "&file=zip")).status, 404);
  // archivo aún no cargado en KV
  await STUDIO.delete("asset:libro51:movil.pdf");
  assert.equal((await get(env, "/api/libro51/download?token=" + order.token + "&file=movil")).status, 503);
});

test("Libro51: charge.refunded revoca la orden; descargas y página de gracias responden 410 acceso_revocado", async () => {
  const STUDIO = kv(ASSETS); const env = { STUDIO, STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_t", RESEND_API_KEY: "re_test" };
  const realFetch = globalThis.fetch; const m = mailer(); globalThis.fetch = m.f;
  try {
    await hook(env, { id: "evt_r0", type: "checkout.session.completed", livemode: false, data: { object: session() } });
    const order = await getLibro51Order(env, SID);
    assert.equal((await get(env, "/api/libro51/download?token=" + order.token + "&file=zip")).status, 200);
    // reembolso parcial: no revoca
    const p = await hook(env, { id: "evt_r1", type: "charge.refunded", livemode: false, data: { object: { id: "ch_1", payment_intent: PI, refunded: false, amount: 3234, amount_refunded: 100, metadata: { product: "libro51", kind: "libro51" } } } });
    assert.deepEqual(await p.json(), { ok: true, libro51: true, revoked: false, reason: "reembolso_parcial" });
    assert.equal((await get(env, "/api/libro51/download?token=" + order.token + "&file=zip")).status, 200);
    // reembolso total (el cargo hereda la metadata del PaymentIntent)
    const r = await hook(env, { id: "evt_r2", type: "charge.refunded", livemode: false, data: { object: { id: "ch_1", payment_intent: PI, refunded: true, amount: 3234, amount_refunded: 3234, metadata: { product: "libro51", kind: "libro51" } } } });
    assert.equal((await r.json()).revoked, true);
    for (const f of Object.keys(LIBRO51_FILES)) {
      const d = await get(env, "/api/libro51/download?token=" + order.token + "&file=" + f);
      assert.equal(d.status, 410, f);
      assert.equal((await d.json()).error, "acceso_revocado");
    }
    const o = await get(env, "/api/libro51/order?session_id=" + SID);
    assert.equal(o.status, 410); assert.equal((await o.json()).error, "acceso_revocado");
    assert.equal((await getLibro51Order(env, SID)).downloads, 2, "las descargas revocadas no cuentan");
    // reembolso de otro producto: respuesta de siempre
    const other = await hook(env, { id: "evt_r3", type: "charge.refunded", livemode: false, data: { object: { id: "ch_2", payment_intent: "pi_otro", refunded: true, metadata: {} } } });
    assert.deepEqual(await other.json(), { ok: true, ignored: "reembolso: revíselo en Stripe" });
  } finally { globalThis.fetch = realFetch; }
});

test("Libro51: reembolso sin metadata en el cargo se identifica por PaymentIntent (índice o consulta a Stripe)", async () => {
  const STUDIO = kv(ASSETS); const env = { STUDIO, STRIPE_SECRET_KEY: "sk_test_x" };
  const { order } = await upsertPaidLibro51Order(env, session());
  let rv = await revokeLibro51Order(env, { payment_intent: PI, refunded: true, metadata: {} });
  assert.equal(rv.revoked, true);
  assert.equal((await downloadLibro51File(env, order.token, "zip")).status, 410);
  // sin índice: consulta las sesiones de Checkout por PaymentIntent
  const S2 = "cs_test_L51segundaSesion0001";
  await upsertPaidLibro51Order(env, session({ id: S2, payment_intent: "pi_sin_indice" }));
  await STUDIO.delete("libro51:pi:pi_sin_indice");
  const f = async (u) => { assert.match(String(u), /\/checkout\/sessions\?payment_intent=pi_sin_indice/); return Response.json({ data: [session({ id: S2 })] }); };
  rv = await revokeLibro51Order(env, { payment_intent: "pi_sin_indice", refunded: true, metadata: {} }, Date.now(), f);
  assert.equal(rv.revoked, true);
});

test("Libro51: correo de entrega = plantilla aprobada, idempotente (sent.delivery + Idempotency-Key), reintento por cron", async () => {
  const STUDIO = kv(ASSETS); const env = { STUDIO, RESEND_API_KEY: "re_test" };
  const { order } = await upsertPaidLibro51Order(env, session());
  const m = mailer();
  assert.equal(await sendLibro51Delivery(env, order, Date.now(), m.f), true);
  assert.equal(await sendLibro51Delivery(env, order, Date.now(), m.f), false);
  assert.equal(await sendLibro51Delivery(env, await getLibro51Order(env, SID), Date.now(), m.f), false);
  assert.equal(m.sent.length, 1);
  const x = m.sent[0];
  assert.equal(x.h["idempotency-key"], "libro51-" + SID + "-delivery");
  assert.deepEqual(x.b.tags, [{ name: "product", value: "libro51" }, { name: "stage", value: "delivery" }]);
  assert.equal(x.b.reply_to, "niubision@gmail.com");
  assert.equal(x.b.from, "Miguel Morales · NiuBision <reto@niubision.app>");
  assert.deepEqual(x.b.to, ["comprador@example.com"]);
  assert.equal(x.b.subject, "Su libro está listo: NiuBision 51 Programas");
  assert.ok(!/\{\{LINK_/.test(x.b.html), "sin marcadores sin reemplazar");
  for (const f of Object.keys(LIBRO51_FILES)) {
    const u = "https://api.niubision.com/api/libro51/download?token=" + order.token + "&file=" + f;
    assert.ok(x.b.html.includes(u.replace(/&/g, "&amp;")), "html " + f);
    assert.ok(x.b.text.includes(u), "text " + f);
  }
  assert.match(x.b.html, /todas las ventas son finales/);
  assert.match(x.b.text, /le devolvemos el dinero/);
  // la plantilla embebida es la aprobada, byte por byte, si el archivo fuente está en el box
  const src = "/workspace/libro51-launch/emails/entrega-libro51.html";
  if (existsSync(src)) assert.equal(LIBRO51_EMAIL_HTML, readFileSync(src, "utf8"));

  // Resend falla: no se marca; el cron lo reintenta
  const S3 = "cs_test_L51terceraSesion00001";
  const { order: o3 } = await upsertPaidLibro51Order(env, session({ id: S3, payment_intent: "pi_3" }));
  const fail = mailer(500);
  assert.equal(await sendLibro51Delivery(env, o3, Date.now(), fail.f), false);
  assert.equal((await getLibro51Order(env, S3)).sent.delivery, 0);
  const ok = mailer();
  const out = await runLibro51Retries(env, Date.now(), ok.f);
  assert.equal(out.sent, 1);
  assert.equal(ok.sent.length, 1);
  assert.ok((await getLibro51Order(env, S3)).sent.delivery > 0);
  // sin RESEND_API_KEY no marca nada
  const S4 = "cs_test_L51cuartaSesion000001";
  const { order: o4 } = await upsertPaidLibro51Order({ STUDIO }, session({ id: S4 }));
  assert.equal(await sendLibro51Delivery({ STUDIO }, o4, Date.now(), ok.f), false);
  assert.equal((await getLibro51Order(env, S4)).sent.delivery, 0);
  // orden revocada: no se reenvía
  const fresh3 = await getLibro51Order(env, S3); fresh3.revoked = true; fresh3.sent.delivery = 0; await STUDIO.put("libro51:order:" + S3, JSON.stringify(fresh3));
  assert.equal(await sendLibro51Delivery(env, fresh3, Date.now(), ok.f), false);
});

// El build escribe dist/, que otras pruebas (seo) reconstruyen en paralelo: aquí no se reconstruye.
// Se revisa la fuente y que build-split.sh copie /libro; la salida dist/web se verifica aparte tras el build.
test("Libro51: /libro, /terminos, enlace en la portada y 4 imágenes de muestra", () => {
  const libro = R("web/libro/index.html");
  const build = R("scripts/build-split.sh");
  assert.match(build, /sub "\$root\/web\/libro\/index\.html" "\$out\/web\/libro\/index\.html"/);
  assert.match(build, /cp -r "\$root\/web\/assets" "\$out\/web\/"/);
  assert.match(libro, /var API = "__API_URL__";/);
  assert.ok(!libro.includes("https://api.niubision.com/api"), "la fuente no fija la API de producción");
  assert.match(libro, /<meta name="robots" content="__ROBOTS__">/);
  assert.match(libro, /<link rel="canonical" href="__WEB_URL__\/libro\/">/);
  assert.match(libro, /\$32\.34 USD/);
  assert.match(libro, /\$29 USD \+ IVU/);
  assert.match(libro, /Comprar ahora y descargar · \$32\.34/);
  assert.match(libro, /todas las ventas son finales\. Si el archivo le llega dañado o no abre/);
  assert.match(libro, /\/libro51\/checkout/);
  assert.match(libro, /\/libro51\/order\?session_id=/);
  for (const img of ["portada-opcion-a.png", "carta-004-quiz.png", "carta-195-apertura-hombro-4.png", "carta-153-registro-cinco5-dia1.png"]) {
    assert.ok(libro.includes("/assets/libro51/" + img), img);
    assert.ok(existsSync("web/assets/libro51/" + img), "web/assets " + img);
  }
  // JSON-LD Product con offers (evita el error de Search Console que corrigió el PR #86)
  const lds = [...libro.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1].replace(/__WEB_URL__/g, "https://niubision.com")));
  const products = lds.filter((x) => [].concat(x["@type"] || []).includes("Product"));
  assert.equal(products.length, 1);
  assert.equal(products[0].offers.price, "32.34");
  assert.equal(products[0].offers.priceCurrency, "USD");
  assert.ok(!/aggregateRating|"review"/.test(libro));
  assert.ok(!libro.includes("<\\/script"));
  for (const m of libro.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) if (!/ld\+json/.test(m[1])) assert.doesNotThrow(() => new Function(m[2]));

  const terms = R("web/terminos.html");
  assert.match(terms, /<b>NiuBision: 51 Programas:<\/b> producto digital de pago único, \$29 USD \+ IVU \(11\.5 %\) = \$32\.34 USD total\. Por tratarse de un archivo digital, todas las ventas son finales\. Si el archivo le llega dañado o no abre, escriba a .* y le enviamos una copia que funcione o, si no se puede resolver, le devolvemos el dinero\./);
  assert.match(terms, /Reto 21 días/, "la cláusula del Reto sigue igual");
  assert.match(R("web/index.html"), /<a href="\/libro\/">Libro · 51 Programas<\/a>/);
  assert.match(build, /\/libro\/<\/loc>/);
  assert.match(R("web/index.html"), /id="quien"/);
});

test("Libro51: precio y política coherentes entre /libro, /terminos y el correo", () => {
  const policy = /todas las ventas son finales\. Si (el|algún) archivo (le llega dañado o no abre|no abre o le llega dañado)/;
  const libro = R("web/libro/index.html"), terms = R("web/terminos.html");
  const mail = renderLibro51Email({}, { token: "a".repeat(64) });
  for (const [n, s] of [["libro", libro], ["terminos", terms], ["correo html", mail.html], ["correo texto", mail.text]]) {
    assert.match(s, policy, n);
    assert.match(s.replace(/<[^>]+>/g, ""), /copia que funcione o, si no se puede resolver, le devolvemos el dinero/, n);
  }
  for (const [n, s] of [["libro", libro], ["terminos", terms]]) assert.match(s, /\$32\.34/, n);
  assert.match(LIBRO51.description, /32\.34 USD total/);
});

test("Libro51 v6: portada opción A, 276 págs. carta / 281 págs. móvil, 19.2 MB, eslogan exacto, descripción y correo actualizados", () => {
  const libro = R("web/libro/index.html");
  assert.match(libro, /<img src="\/assets\/libro51\/portada-opcion-a\.png"/);
  assert.ok(!libro.includes("carta-001-portada.png"), "la portada anterior ya no se usa");
  assert.ok(existsSync("web/assets/libro51/portada-opcion-a.png"));
  assert.match(libro, /"image": \["__WEB_URL__\/assets\/libro51\/portada-opcion-a\.png"\]/);
  assert.match(libro, /PDF teléfono \(281 págs\.\)/);
  assert.match(libro, /PDF carta rellenable \(276 págs\.\)/);
  assert.match(libro, /276 págs\. carta rellenable · 281 págs\. móvil/);
  assert.match(libro, /Bono Excel \(5 pestañas\)/);
  assert.match(libro, /\.ZIP · 19\.2 MB/);
  assert.ok(!/267 p|278 p|282 p/.test(libro), "sin conteos de páginas anteriores");
  assert.match(LIBRO51.description, /PDF carta rellenable \(276 págs\.\) \+ PDF móvil \(281 págs\.\)/);
  assert.match(LIBRO51_EMAIL_HTML, /Descargar PDF para teléfono \(281 páginas\)/);
  assert.match(LIBRO51_EMAIL_HTML, /Descargar PDF carta rellenable \(276 páginas\)/);
  assert.match(LIBRO51_EMAIL_HTML, /\.ZIP · 19\.2 MB/);
  const mail = renderLibro51Email({}, { token: "a".repeat(64) });
  assert.match(mail.text, /PDF para teléfono \(281 páginas\)/);
  assert.match(mail.text, /PDF carta rellenable \(276 páginas\)/);
  assert.match(mail.text, /\.ZIP · 19\.2 MB/);
  for (const [n, t] of [["libro", libro], ["correo html", mail.html], ["correo texto", mail.text]]) {
    assert.ok(!t.includes("20.9 MB") && !t.includes("18.9 MB"), n + " todavía dice un tamaño anterior del ZIP");
    assert.ok(!/see the work/i.test(t), n + " todavía dice See the work");
    assert.ok(!/El trabajo se ve\. No se finge/.test(t), n + " usa el eslogan anterior");
    assert.ok(t.includes("El trabajo se ve, no se finge"), n + " no tiene el eslogan exacto");
  }
  assert.match(libro, /\$32\.34/);
  assert.match(libro, /todas las ventas son finales/);
  const up = R("scripts/libro51-upload-assets.sh");
  for (const h of ["c6c4d6763c4181895294ce0f4d89dc8a8ba58b1f38f0fd20966eb98b473d3663", "43ca9f6a7e72e93252558e71d3a47695ec0d632cbe4b760af2d0901c376c8592", "8fc70fcdbc386a0faa366591e8bf986147549de33e01607a47074f64dfe1636a", "e64967635eb178256538b48750b670ad632834d9216925836030d4bf624959b4", "d3453be0554aa58cfa1c1af87a79290d430f0553249147e0ca2a33d231f574e2"]) assert.ok(up.includes(h), h);
  for (const h of ["d26496155b0383d4d87e3c05cb545cf60deba48cf468445cc3256d90d847ec85", "b91a18817a78e8f3e2271a79541de12e57aa8230369d8557ffaae3e99a93291d", "ad111a3bc295d103d8e2fbfe2e8b2c1f2f14a85097590f3eeca5618db0f3754a"]) assert.ok(!up.includes(h), "hash anterior " + h);
});
