import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reto21CheckoutParams, createReto21Checkout, upsertPaidOrder, getOrder, dueStage, runReto21Followups, reto21Download, renderEmail, sendStage, RETO21, RETO21_EMAILS, isToken } from "../cloud/reto21.js";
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
const SID = "cs_test_a1B2c3D4e5F6g7H8i9J0";
const session = (extra) => Object.assign({ id: SID, object: "checkout.session", payment_status: "paid", livemode: false, amount_total: 1900, metadata: { product: "reto21", kind: "reto21" }, customer_details: { email: "comprador@example.com", name: "Ana Prueba" } }, extra || {});
function mailer() { const sent = []; const f = async (u, o) => { sent.push({ u, h: o.headers, b: JSON.parse(o.body) }); return new Response("{}", { status: 200 }); }; return { sent, f }; }

test("Reto21: checkout de pago único a 19.00 USD con metadata y URLs de niubision.com", async () => {
  const p = reto21CheckoutParams({}, { email: "a@b.co" });
  assert.equal(p.mode, "payment");
  assert.equal(p["line_items[0]"].price_data.unit_amount, 1900);
  assert.equal(p["line_items[0]"].price_data.product_data.name, "Reto 21 días — No esperes a enero · NiuBision");
  assert.equal(p["line_items[0]"].price_data.product_data.description, "21 días de estándar en diciembre: guía PDF de 10 páginas + tracker imprimible + seguimiento días 1, 7, 14 y 21.");
  assert.deepEqual(p.metadata, { product: "reto21", kind: "reto21" });
  assert.equal(p.success_url, "https://niubision.com/?reto21=ok&session_id={CHECKOUT_SESSION_ID}#reto-21-dias");
  assert.equal(p.cancel_url, "https://niubision.com/#reto-21-dias");
  assert.equal(p.customer_email, "a@b.co");
  assert.equal(reto21CheckoutParams({}, { email: "no-es-email" }).customer_email, undefined);
  assert.equal(reto21CheckoutParams({}, { amount: 1 })["line_items[0]"].price_data.unit_amount, 1900, "el cliente no fija el precio");
  let body; const f = async (u, o) => { body = new URLSearchParams(o.body); return Response.json({ id: SID, url: "https://checkout.stripe.com/c/pay/x" }); };
  const r = await createReto21Checkout({ STRIPE_SECRET_KEY: "sk_test_x" }, {}, f);
  assert.equal(r.amount, "19.00");
  assert.equal(body.get("metadata[product]"), "reto21");
  assert.equal(body.get("line_items[0][price_data][unit_amount]"), "1900");
  assert.equal(body.get("success_url"), "https://niubision.com/?reto21=ok&session_id={CHECKOUT_SESSION_ID}#reto-21-dias");
});

test("Reto21: endpoint de checkout inerte sin Stripe y rechaza llave live sin OK", async () => {
  const env = { STUDIO: kv() };
  const call = (e) => worker.fetch(new Request("https://x/api/reto21/checkout", { method: "POST", body: "{}" }), e, {});
  assert.equal((await call(env)).status, 501);
  assert.equal((await call({ ...env, STRIPE_SECRET_KEY: "rk_live_x" })).status, 400);
});

test("Reto21: webhook idempotente (mismo evento o misma sesión = una orden, un correo)", async () => {
  const STUDIO = kv(); const env = { STUDIO, STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_t", RESEND_API_KEY: "re_test" };
  const realFetch = globalThis.fetch; const m = mailer(); globalThis.fetch = m.f;
  try {
    const send = async (id) => { const raw = JSON.stringify({ id, type: "checkout.session.completed", livemode: false, data: { object: session() } }); const sig = await signPayload("whsec_t", raw); return worker.fetch(new Request("https://x/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": sig }, body: raw }), env, {}); };
    const r1 = await send("evt_1"); assert.equal(r1.status, 200); assert.equal((await r1.json()).created, true);
    const r2 = await send("evt_1"); assert.equal((await r2.json()).duplicate, true);
    const r3 = await send("evt_2"); assert.equal((await r3.json()).created, false);
    const welcome = m.sent.filter((x) => x.u === "https://api.resend.com/emails");
    assert.equal(welcome.length, 1);
    assert.equal(welcome[0].b.subject, "Tu Día 1 es hoy. No esperes a enero.");
    assert.deepEqual(welcome[0].b.to, ["comprador@example.com"]);
    assert.equal(welcome[0].h["idempotency-key"], "reto21-" + SID + "-welcome");
    const o = await getOrder(env, SID);
    assert.ok(o.sent.welcome > 0); assert.ok(isToken(o.token));
    assert.equal([...STUDIO.m.keys()].filter((k) => k.startsWith("reto21:order:")).length, 1);
  } finally { globalThis.fetch = realFetch; }
});

test("Reto21: correo de bienvenida = texto aprobado + enlaces de descarga con token", async () => {
  const env = { STUDIO: kv() };
  const { order } = await upsertPaidOrder(env, session(), 0);
  const e = renderEmail(env, "welcome", order);
  assert.ok(e.text.startsWith("Bienvenido al estándar.\n\nAcabas de hacer lo que la mayoría no hace en diciembre: empezar."));
  assert.match(e.text, /1\. 30 minutos bastan\. Si el día explota, versión mínima de 10 minutos\. Nunca cero\./);
  assert.match(e.text, /Meta: 17 de 21 días marcados\. No perfecto: presente\./);
  assert.match(e.text, /— Miguel Morales, NiuBision\nVisión brutal\. Trabajo real\./);
  assert.ok(e.text.includes("https://api.niubision.com/api/reto21/download?token=" + order.token + "&file=guia"));
  assert.ok(e.html.includes("file=tracker"));
  assert.deepEqual(Object.keys(RETO21_EMAILS), ["welcome", "d1", "d7", "d14", "d21"]);
  assert.equal(RETO21_EMAILS.d1.subject, "Día 1: Sesión A. Sin negociar.");
  assert.equal(RETO21_EMAILS.d7.subject, "7 días. Revisa tu tracker con honestidad.");
  assert.equal(RETO21_EMAILS.d14.subject, "14 días. Ya no es un reto, es tu sistema.");
  assert.equal(RETO21_EMAILS.d21.subject, "Día 21: prueba tu progreso.");
  assert.ok(!/download\?token/.test(renderEmail(env, "d7", order).text));
});

test("Reto21: sin RESEND_API_KEY no marca nada (el cron lo reintenta)", async () => {
  const env = { STUDIO: kv() };
  const { order } = await upsertPaidOrder(env, session(), 0);
  assert.equal(await sendStage(env, order, "welcome", 1), false);
  assert.equal((await getOrder(env, SID)).sent.welcome, 0);
});

test("Reto21: descarga solo con token válido; nombre de archivo correcto", async () => {
  const env = { STUDIO: kv({ "asset:reto21:guia.pdf": "%PDF-1.7 guia" }) };
  const { order } = await upsertPaidOrder(env, session(), 0);
  const get = (q) => worker.fetch(new Request("https://x/api/reto21/download?" + q), env, {});
  const ok = await get("token=" + order.token + "&file=guia");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "application/pdf");
  assert.equal(ok.headers.get("content-disposition"), 'attachment; filename="reto-21-dias-guia.pdf"');
  assert.match(ok.headers.get("cache-control"), /no-store/);
  assert.equal(await ok.text(), "%PDF-1.7 guia");
  assert.equal((await get("token=" + "f".repeat(64) + "&file=guia")).status, 404, "token inventado");
  assert.equal((await get("token=abc&file=guia")).status, 404, "token mal formado");
  assert.equal((await get("token=" + order.token + "&file=../secreto")).status, 404, "archivo fuera de la lista");
  assert.equal((await get("token=" + order.token + "&file=tracker")).status, 503, "PDF aún no cargado en KV");
  const o = await getOrder(env, SID); o.revoked = true; await env.STUDIO.put("reto21:order:" + SID, JSON.stringify(o));
  assert.equal((await reto21Download(env, order.token, "guia")).status, 410);
});

test("Reto21: página de gracias verifica con Stripe si el webhook no ha llegado", async () => {
  const env = { STUDIO: kv(), STRIPE_SECRET_KEY: "sk_test_x" };
  const realFetch = globalThis.fetch; let paid = false;
  globalThis.fetch = async (u) => { if (String(u).startsWith("https://api.stripe.com/v1/checkout/sessions/")) return Response.json(session({ payment_status: paid ? "paid" : "unpaid" })); return new Response("{}"); };
  try {
    const get = (sid) => worker.fetch(new Request("https://x/api/reto21/order?session_id=" + sid), env, {});
    assert.equal((await get("nada")).status, 400);
    assert.equal((await get(SID)).status, 202);
    paid = true;
    const r = await get(SID); assert.equal(r.status, 200);
    const j = await r.json();
    assert.match(j.downloads.guia, /^https:\/\/api\.niubision\.com\/api\/reto21\/download\?token=[a-f0-9]{64}&file=guia$/);
    assert.equal(j.email, "c•••@example.com");
    const again = await (await get(SID)).json(); assert.equal(again.downloads.guia, j.downloads.guia, "misma orden");
  } finally { globalThis.fetch = realFetch; }
});

test("Reto21: calendario de seguimiento días 1, 7, 14 y 21 (una vez cada uno)", async () => {
  const H = 3600e3, D = 24 * H;
  const o = { paidAt: 0, sent: { welcome: 1, d1: 0, d7: 0, d14: 0, d21: 0 } };
  assert.equal(dueStage(o, 23 * H).stage, null);
  assert.equal(dueStage(o, D).stage, "d1");
  assert.equal(dueStage({ ...o, sent: { ...o.sent, d1: 1 } }, 6 * D).stage, null);
  assert.equal(dueStage({ ...o, sent: { ...o.sent, d1: 1 } }, 7 * D).stage, "d7");
  assert.deepEqual(dueStage(o, 15 * D), { stage: "d14", skip: ["d1", "d7"] }, "atrasos: solo la más reciente");
  assert.equal(dueStage({ ...o, sent: { welcome: 0, d1: 0, d7: 0, d14: 0, d21: 0 } }, 2 * D).stage, "welcome");

  const env = { STUDIO: kv(), RESEND_API_KEY: "re_test" }; const m = mailer();
  const { order } = await upsertPaidOrder(env, session(), 0);
  await sendStage(env, order, "welcome", 1, m.f);
  const subjects = () => m.sent.map((x) => x.b.subject);
  for (const t of [3600e3, 23 * H]) await runReto21Followups(env, t, m.f);
  assert.deepEqual(subjects(), ["Tu Día 1 es hoy. No esperes a enero."]);
  for (const t of [D, D + H, 2 * D]) await runReto21Followups(env, t, m.f);
  assert.equal(subjects().filter((s) => s === "Día 1: Sesión A. Sin negociar.").length, 1);
  for (const t of [7 * D, 7 * D + H, 14 * D, 14 * D + H, 21 * D, 21 * D + H, 30 * D]) await runReto21Followups(env, t, m.f);
  assert.deepEqual(subjects(), ["Tu Día 1 es hoy. No esperes a enero.", "Día 1: Sesión A. Sin negociar.", "7 días. Revisa tu tracker con honestidad.", "14 días. Ya no es un reto, es tu sistema.", "Día 21: prueba tu progreso."]);
  assert.equal(env.STUDIO.m.has("reto21:active:" + SID), false, "sale del cron al terminar");
});

test("Reto21: web y app (sección, precio, portada opcional, tarjeta solo para visitantes)", () => {
  const w = R("web/index.html"), a = R("app/app.js");
  assert.match(w, /<section class="block reto21" id="reto-21-dias"/);
  assert.match(w, /Reto 21 días — No esperes a enero/);
  assert.match(w, /Empieza hoy — \$19/);
  assert.match(w, /<b>\$19 USD<\/b><span>Lanzamiento<\/span><s>\$27 USD<\/s><span>Precio regular<\/span>/);
  for (const t of ["Diciembre también cuenta.", "Si cumples el 80% de los 21 días, ganas el reto.", "lechón, pasteles, tembleque", "El riesgo lo ponemos nosotros; el trabajo lo pones tú.", "¿Esto sustituye coaching personalizado?", "Enero va a llegar igual. La pregunta es si llegas esperando o llegas con 21 días de estándar encima."]) assert.ok(w.includes(t), t);
  assert.equal((w.match(/<div class="faq">\n?\s*<details>/g) || []).length >= 1, true);
  assert.match(w, /var API = "__API_URL__";/); assert.match(w, /API \+ "\/reto21\/checkout"/);
  assert.ok(w.indexOf('id="planes"') < w.indexOf('id="reto-21-dias"') && w.indexOf('id="reto-21-dias"') < w.indexOf('id="quien"'));
  assert.match(R("scripts/build-split.sh"), /reto-21-dias-portada\.jpg/);
  assert.match(a, /state\.role === "guest" \? reto21CardHtml\(\) : ""/);
  assert.equal(RETO21.cents, 1900); assert.equal(RETO21.regularCents, 2700);
});
