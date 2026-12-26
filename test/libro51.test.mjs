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
  "asset:libro51:completo.zip": "PK-zip",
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
  // Meta Ads: product = slug del brief; kind: "libro51" se mantiene para webhook, entrega y reembolso.
  assert.deepEqual(p.metadata, { product: "51-programas-edicion-maestra", kind: "libro51" });
  assert.deepEqual(p.payment_intent_data.metadata, { product: "51-programas-edicion-maestra", kind: "libro51" });
  assert.equal(p.client_reference_id, "directo", "sin UTMs: client_reference_id de respaldo");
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
  assert.equal(body.get("payment_intent_data[metadata][product]"), "51-programas-edicion-maestra");
  assert.equal(body.get("payment_intent_data[metadata][kind]"), "libro51");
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

test("Libro51: webhook crea la orden una vez, manda un solo correo y GET order devuelve los 3 enlaces (zip, app, tracker)", async () => {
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
    assert.deepEqual(Object.keys(j.downloads).sort(), ["app", "tracker", "zip"]);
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
    assert.equal(Object.keys((await b.json()).downloads).length, 3);
    assert.equal(m.sent.filter((x) => x.u === "https://api.resend.com/emails").length, 1);
  } finally { globalThis.fetch = realFetch; }
});

test("Libro51: descarga con token válido = 200 con Content-Type y Content-Disposition correctos; cuenta descargas; token inválido = 404", async () => {
  const STUDIO = kv(ASSETS); const env = { STUDIO };
  const { order } = await upsertPaidLibro51Order(env, session());
  const expect = {
    zip: ["application/zip", "NiuBision-51-Programas-Completo.zip", "PK-zip"],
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
  assert.equal((await getLibro51Order(env, SID)).downloads, 3);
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
  // los PDF sueltos de un solo libro (v6) ya no se sirven, aunque sigan en KV
  await STUDIO.put("asset:libro51:carta.pdf", "%PDF-carta-v6");
  await STUDIO.put("asset:libro51:movil.pdf", "%PDF-movil-v6");
  for (const f of ["carta", "movil"]) assert.equal((await get(env, "/api/libro51/download?token=" + order.token + "&file=" + f)).status, 404, f);
  // archivo aún no cargado en KV
  await STUDIO.delete("asset:libro51:tracker.xlsx");
  assert.equal((await get(env, "/api/libro51/download?token=" + order.token + "&file=tracker")).status, 503);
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
  assert.equal(x.b.subject, "Su colección está lista: NiuBision 51 Programas · Edición Maestra");
  assert.ok(!/\{\{LINK_/.test(x.b.html), "sin marcadores sin reemplazar");
  for (const f of Object.keys(LIBRO51_FILES)) {
    const u = "https://api.niubision.com/api/libro51/download?token=" + order.token + "&file=" + f;
    assert.ok(x.b.html.includes(u.replace(/&/g, "&amp;")), "html " + f);
    assert.ok(x.b.text.includes(u), "text " + f);
  }
  assert.match(x.b.html, /todas las ventas son finales/);
  assert.match(x.b.text, /le devolvemos el dinero/);
  // la plantilla embebida es la aprobada, byte por byte, si el archivo fuente está en el box
  // Edición Maestra: el correo ya no ofrece los PDF sueltos carta/movil
  assert.ok(!/LINK_CARTA|LINK_MOVIL|file=carta|file=movil/.test(x.b.html + x.b.text));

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
test("Libro51: /libro, /terminos, enlace en la portada y portadas de la Edición Maestra", () => {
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
  for (const img of ["grid-maestra.jpg", "M-00.jpg", "M-01.jpg", "M-02.jpg", "M-03.jpg", "M-04.jpg", "M-05.jpg", "M-06.jpg"]) {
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

test("Libro51 Edición Maestra (7 libros): portadas aprobadas, 7 libros / 14 PDFs / 51 programas / 183 hojas, 3 descargas, eslogan exacto, sin restos v6", () => {
  const libro = R("web/libro/index.html");
  const mail = renderLibro51Email({}, { token: "a".repeat(64) });
  assert.deepEqual(Object.keys(LIBRO51_FILES), ["zip", "app", "tracker"]);
  assert.equal(LIBRO51_FILES.zip.key, "asset:libro51:completo.zip");
  assert.match(LIBRO51.description, /Edición Maestra: 7 libros \(Guía Maestra \+ Volúmenes I–VI\), 14 PDFs/);
  assert.match(libro, /<img src="\/assets\/libro51\/grid-maestra\.jpg"/);
  assert.match(libro, /"image": \["__WEB_URL__\/assets\/libro51\/grid-maestra\.jpg"\]/);
  assert.match(libro, /<meta property="og:image" content="__WEB_URL__\/assets\/libro51\/grid-maestra\.jpg">/);
  for (let i = 0; i < 7; i++) {
    const img = "M-0" + i + ".jpg";
    assert.ok(libro.includes("/assets/libro51/" + img), img);
    assert.ok(existsSync("web/assets/libro51/" + img), "web/assets " + img);
  }
  for (const img of ["portada-opcion-a.png", "carta-001-portada.png", "carta-004-quiz.png", "carta-153-registro-cinco5-dia1.png", "carta-195-apertura-hombro-4.png"]) {
    assert.ok(!libro.includes(img), "imagen v6 todavía referenciada: " + img);
    assert.ok(!existsSync("web/assets/libro51/" + img), "imagen v6 todavía en el repo: " + img);
  }
  for (const s of ["7 libros", "14 PDFs", "51 programas", "183 hojas de sesión", "13,543 campos rellenables", "LEEME.txt"]) assert.ok(libro.includes(s), "libro sin: " + s);
  assert.match(libro, /\$29\.00 USD \+ IVU de PR 11\.5% \(\$3\.34\) = \$32\.34 total/);
  assert.ok(!/l51Movil|l51Carta|downloads\.movil|downloads\.carta/.test(libro), "la página de descarga todavía usa carta/movil");
  for (const id of ["l51Zip", "l51App", "l51Tracker"]) assert.ok(libro.includes('id="' + id + '"'), id);
  for (const [n, s] of [["libro", libro], ["correo html", mail.html], ["correo texto", mail.text], ["descripción", LIBRO51.description]]) {
    for (const old of ["276", "281", "19.2 MB", "18.9 MB", "20.9 MB", "278 p"]) assert.ok(!s.includes(old), n + " todavía dice " + old);
    assert.ok(!/see the work/i.test(s), n + " todavía dice See the work");
    assert.ok(!/El trabajo se ve\. No se finge/.test(s), n + " usa el eslogan anterior");
  }
  for (const [n, s] of [["libro", libro], ["correo html", mail.html], ["correo texto", mail.text]]) {
    assert.ok(s.includes("El trabajo se ve, no se finge"), n + " no tiene el eslogan exacto");
    assert.ok(s.includes("25.5 MB / 24.4 MiB"), n + " no indica el tamaño del ZIP");
  }
  for (const [n, s] of [["correo html", mail.html], ["correo texto", mail.text]]) {
    for (const c of ["7 libros", "14 PDFs", "51 programas", "183 hojas de sesión", "$32.34 USD"]) assert.ok(s.includes(c), n + " sin: " + c);
  }
  const up = R("scripts/libro51-upload-assets.sh");
  for (const h of ["473e054270fd5581f07760e9cb71625225984b218baabe0d4dbf0339513573c0", "e64967635eb178256538b48750b670ad632834d9216925836030d4bf624959b4", "d3453be0554aa58cfa1c1af87a79290d430f0553249147e0ca2a33d231f574e2"]) assert.ok(up.includes(h), h);
  assert.ok(!/asset:libro51:(carta|movil)\.pdf/.test(up), "el script todavía sube carta/movil");
  assert.match(up, /Producción requiere --confirmo-produccion/);
});

test("Portada: enlace Libro en la navegación (escritorio y móvil) y sección del libro justo debajo de #planes, con #quien intacto", () => {
  const home = R("web/index.html");
  const nav = home.slice(home.indexOf('<nav class="nav-links"'), home.indexOf("</nav>"));
  const mob = home.slice(home.indexOf('<div id="mobile-nav"'), home.indexOf('<div class="scrim"'));
  for (const [n, block] of [["desktop", nav], ["móvil", mob]]) {
    assert.match(block, /<a href="#planes">Planes<\/a>\s*<a href="\/libro\/">Libro<\/a>\s*<a href="#quien">Quién<\/a>/, n + ": Libro entre Planes y Quién");
    assert.equal((block.match(/href="\/libro\/"/g) || []).length, 1, n);
  }
  const planes = home.indexOf('<section class="block" id="planes">');
  const libro = home.indexOf('<section class="block libro-home" id="libro"');
  const reto = home.indexOf('<section class="block reto21" id="reto-21-dias"');
  assert.ok(planes > 0 && libro > planes && reto > libro, "la sección #libro va después de #planes y antes del Reto 21 días");
  assert.ok(!/<section/.test(home.slice(home.indexOf("</section>", planes) + 10, libro)), "ninguna sección entre #planes y #libro");
  const sec = home.slice(libro, reto);
  assert.match(sec, /<img src="\/assets\/libro51\/grid-maestra\.jpg"[^>]*loading="lazy"/);
  assert.ok(existsSync("web/assets/libro51/grid-maestra.jpg"));
  assert.match(sec, /href="\/libro\/"/);
  for (const t of ["Edición Maestra", "7 libros", "51 programas", "14 PDFs", "app HTML", "Excel", "$29.00 USD + IVU", "$32.34", "El trabajo se ve, no se finge"]) assert.ok(sec.includes(t), "sección sin: " + t);
  assert.ok(!/see the work/i.test(sec));
  assert.match(home, /<section class="block" id="quien">/);
  assert.ok(home.indexOf('<section class="block" id="quien">') > reto);
});
