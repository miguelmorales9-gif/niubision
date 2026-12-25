// NiuBision: 51 Programas (libro51) — libro digital de pago único.
// Cobro: Stripe Checkout (pago único, $29.00 USD + IVU de PR 11.5 % = $32.34 USD total).
// Edición Maestra (7 libros): entrega de 3 descargas privadas con token (zip con los 17 archivos, app, tracker) + 1 correo de entrega por Resend.
// Los archivos NO viven en el repo: se suben al KV STUDIO (asset:libro51:*) con scripts/libro51-upload-assets.sh.
// Inerte sin STRIPE_SECRET_KEY (checkout) y sin RESEND_API_KEY (el correo queda pendiente y el cron horario lo reintenta).
// Política (Miguel, 20 dic 2026): ventas finales; si el archivo llega dañado o no abre, reemplazo o reembolso.
import { stripeApi } from "./stripe.js";
import { sanitizeUtm, clientReferenceId, LIBRO51_PRODUCT_SLUG } from "./metacapi.js";

export const LIBRO51 = {
  id: "libro51",
  cents: 3234, // CONFIRMADO por Miguel: 29.00 USD + IVU PR 11.5 % (3.34) = 32.34 USD total
  name: "NiuBision: 51 Programas · Edición Maestra (7 libros)",
  description: "Edición Maestra: 7 libros (Guía Maestra + Volúmenes I–VI), 14 PDFs (7 Edición Carta rellenable con 13,543 campos rellenables + 7 Edición Teléfono), 51 programas, 183 hojas de sesión, App HTML interactiva, Bono Excel de sobrecarga progresiva y LEEME.txt. Precio: 29 USD + IVU de PR (3.34) = 32.34 USD total."
};

export const LIBRO51_FILES = {
  zip:     { key: "asset:libro51:completo.zip", filename: "NiuBision-51-Programas-Completo.zip",            contentType: "application/zip" },
  app:     { key: "asset:libro51:app.html",     filename: "NiuBision-51-Programas-app.html",                contentType: "text/html; charset=utf-8" },
  tracker: { key: "asset:libro51:tracker.xlsx", filename: "NiuBision-Registro-Sobrecarga-Progresiva.xlsx",  contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }
};
export const LIBRO51_FILE_IDS = ["zip", "app", "tracker"];

const K = {
  order: (sid) => "libro51:order:" + sid,
  tok: (t) => "libro51:tok:" + t,
  pi: (pi) => "libro51:pi:" + pi
};
const SID_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const TOK_RE = /^[a-f0-9]{64}$/;
export const isSessionId = (s) => SID_RE.test(String(s || ""));
export const isToken = (t) => TOK_RE.test(String(t || ""));
const emailOk = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || "").trim());

export function webUrl(env) { return String((env && env.WEB_URL) || "https://niubision.com").replace(/\/$/, ""); }
export function apiUrl(env) { return String((env && env.API_PUBLIC_URL) || "https://api.niubision.com").replace(/\/$/, ""); }

/**
 * Parámetros de Stripe Checkout (exportado para pruebas). Precio fijo del servidor: no confía en el cliente.
 * Medición (Meta Ads): UTMs del navegador → client_reference_id (slug, máx. 200) + metadata de la sesión y del PaymentIntent.
 * kind: "libro51" se mantiene: es la clave con la que el webhook, la entrega y el reembolso reconocen la compra.
 */
export function libro51CheckoutParams(env, body) {
  const web = webUrl(env);
  const email = String((body && body.email) || "").trim();
  const utm = sanitizeUtm(body);
  const meta = Object.assign({ product: LIBRO51_PRODUCT_SLUG, kind: "libro51" }, utm);
  let ids = {}; try { ids = JSON.parse((env && env.STRIPE_PRICES) || "{}"); } catch (e) {}
  const line = ids.libro51
    ? { price: ids.libro51, quantity: 1 }
    : { price_data: { currency: "usd", unit_amount: LIBRO51.cents, product_data: { name: LIBRO51.name, description: LIBRO51.description } }, quantity: 1 };
  return {
    mode: "payment",
    "line_items[0]": line,
    client_reference_id: clientReferenceId(utm),
    success_url: web + "/libro/?libro51=ok&session_id={CHECKOUT_SESSION_ID}",
    cancel_url: web + "/libro/#comprar",
    locale: "es",
    customer_email: emailOk(email) ? email : undefined,
    customer_creation: "if_required",
    submit_type: "pay",
    metadata: meta,
    payment_intent_data: { metadata: meta, description: LIBRO51.name }
  };
}
export async function createLibro51Checkout(env, body, fetcher = fetch) {
  const s = await stripeApi(env, "POST", "/checkout/sessions", libro51CheckoutParams(env, body), fetcher);
  return { url: s.url, id: s.id, amount: (LIBRO51.cents / 100).toFixed(2) };
}

const hex = (u8) => [...u8].map((x) => x.toString(16).padStart(2, "0")).join("");
export function newToken() { return hex(crypto.getRandomValues(new Uint8Array(32))); }

export function isLibro51Session(o) {
  const m = (o && o.metadata) || {};
  return m.product === "libro51" || m.kind === "libro51" || m.product === LIBRO51_PRODUCT_SLUG;
}
const piId = (v) => (v && typeof v === "object" ? String(v.id || "") : String(v || ""));

export async function getLibro51Order(env, sid) {
  if (!isSessionId(sid)) return null;
  const raw = await env.STUDIO.get(K.order(sid));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
async function saveOrder(env, o) { await env.STUDIO.put(K.order(o.sessionId), JSON.stringify(o)); }

/** Crea la orden una sola vez por sesión de Checkout (idempotente: reintentos de Stripe o la página de gracias no duplican). */
export async function upsertPaidLibro51Order(env, session, now = Date.now()) {
  const sid = String((session && session.id) || "");
  if (!isSessionId(sid)) throw Object.assign(new Error("sesion_invalida"), { status: 400 });
  const prev = await getLibro51Order(env, sid);
  if (prev) return { order: prev, created: false };
  const cd = session.customer_details || {};
  const order = {
    sessionId: sid,
    paymentIntent: piId(session.payment_intent),
    email: String(cd.email || session.customer_email || "").trim().slice(0, 200),
    name: String(cd.name || "").trim().slice(0, 120),
    amount: String(((session.amount_total || LIBRO51.cents) / 100).toFixed(2)),
    livemode: !!session.livemode,
    paidAt: now,
    token: newToken(),
    sent: { delivery: 0 },
    downloads: 0,
    revoked: false
  };
  await saveOrder(env, order);
  await env.STUDIO.put(K.tok(order.token), sid);
  if (order.paymentIntent) await env.STUDIO.put(K.pi(order.paymentIntent), sid);
  return { order, created: true };
}

export function libro51DownloadLinks(env, order) {
  const base = apiUrl(env) + "/api/libro51/download?token=" + order.token + "&file=";
  const out = {};
  for (const id of LIBRO51_FILE_IDS) out[id] = base + id;
  return out;
}

// ---- Correo de entrega: Edición Maestra de 7 libros (21 dic 2026) ----
export const LIBRO51_EMAIL_SUBJECT = "Su colección está lista: NiuBision 51 Programas · Edición Maestra";
export const LIBRO51_EMAIL_HTML = "<!doctype html>\n<html lang=\"es\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n  <title>Su colección está lista: NiuBision 51 Programas · Edición Maestra</title>\n</head>\n<body style=\"margin:0;background:#0E0D10;font-family:'Segoe UI',Helvetica,Arial,sans-serif;color:#F3EDE3\">\n  <div style=\"max-width:580px;margin:0 auto;padding:32px 22px\">\n    <p style=\"margin:0 0 18px;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#FFB347;font-weight:700\">NiuBision · 51 Programas · Edición Maestra</p>\n    <h1 style=\"margin:0 0 14px;font-size:26px;line-height:1.2;color:#F3EDE3;font-family:Georgia,serif\">Su colección de 7 libros está lista para descargar.</h1>\n    <p style=\"margin:0 0 18px;font-size:16px;line-height:1.55;color:#D4CDC2\">Gracias por su compra. Aquí tiene sus enlaces privados de descarga. El paquete completo (.ZIP · 25.5 MB / 24.4 MiB) incluye los 17 archivos de la Edición Maestra:</p>\n    <ul style=\"margin:0 0 22px;padding-left:20px;font-size:15px;line-height:1.6;color:#F3EDE3\">\n      <li><strong>7 libros:</strong> Guía Maestra y Selector + Volúmenes I–VI, con 51 programas y 183 hojas de sesión.</li>\n      <li><strong>14 PDFs:</strong> 7 en Edición Carta rellenable (13,543 campos rellenables) y 7 en Edición Teléfono.</li>\n      <li>La App HTML interactiva sin conexión, el Bono Excel de sobrecarga progresiva y LEEME.txt.</li>\n    </ul>\n\n    <div style=\"margin:0 0 26px\">\n      <a href=\"{{LINK_ZIP}}\" style=\"display:block;margin:0 0 12px;padding:15px 18px;border-radius:999px;background:#FF8A1F;color:#0A0A0B;font-weight:700;font-size:16px;text-decoration:none;text-align:center\">Descargar la colección completa · Edición Maestra (.ZIP · 25.5 MB / 24.4 MiB)</a>\n      <a href=\"{{LINK_APP}}\" style=\"display:block;margin:0 0 10px;padding:13px 18px;border-radius:999px;background:#17161B;border:1px solid #3A3741;color:#F3EDE3;font-weight:600;font-size:15px;text-decoration:none;text-align:center\">Descargar App HTML interactiva sin conexión</a>\n      <a href=\"{{LINK_TRACKER}}\" style=\"display:block;margin:0;padding:13px 18px;border-radius:999px;background:#17161B;border:1px solid #7DB8A8;color:#7DB8A8;font-weight:600;font-size:15px;text-decoration:none;text-align:center\">Descargar Bono: Registro de Sobrecarga (.xlsx)</a>\n    </div>\n\n    <div style=\"background:#17161B;border:1px solid #2A2830;border-radius:16px;padding:20px;margin:0 0 22px\">\n      <p style=\"margin:0 0 10px;font-size:14px;font-weight:700;color:#FFB347;text-transform:uppercase;letter-spacing:.08em\">Cómo empezar en 3 pasos</p>\n      <p style=\"margin:0 0 10px;font-size:15px;line-height:1.55;color:#F3EDE3\"><strong>1.</strong> Descomprima el .ZIP y abra 00-Guia-Maestra-y-Selector. Use el selector para elegir UN programa según su meta, nivel y días disponibles.</p>\n      <p style=\"margin:0 0 10px;font-size:15px;line-height:1.55;color:#F3EDE3\"><strong>2.</strong> Anote el volumen (Vol. I a Vol. VI) y la página exacta que indica la tarjeta.</p>\n      <p style=\"margin:0 0 10px;font-size:15px;line-height:1.55;color:#F3EDE3\"><strong>3.</strong> Abra únicamente ese volumen: la Edición Teléfono en su teléfono, o la Edición Carta en la computadora con Adobe Acrobat Reader para rellenar sus registros de 4 semanas y guardarlos.</p>\n      <p style=\"margin:0;font-size:15px;line-height:1.55;color:#F3EDE3\"><strong>App HTML y Bono Excel:</strong> abra la App HTML desde Archivos o Descargas en Chrome, Safari o Edge. Importe el .xlsx en Excel o Google Sheets para registrar su sobrecarga progresiva.</p>\n    </div>\n\n    <p style=\"margin:0 0 14px;font-size:15px;line-height:1.55;color:#D4CDC2\">Precio pagado: $29.00 USD + IVU de PR 11.5 % ($3.34) = <strong style=\"color:#F3EDE3\">$32.34 USD</strong> total.</p>\n    <p style=\"margin:0 0 14px;font-size:15px;line-height:1.55;color:#D4CDC2\">Por tratarse de un archivo digital, todas las ventas son finales. Si algún archivo no abre o le llega dañado, responda a este correo o escriba por WhatsApp al <strong style=\"color:#F3EDE3\">787-454-4038</strong> y le enviamos una copia que funcione o, si no se puede resolver, le devolvemos el dinero.</p>\n    <p style=\"margin:0 0 20px;font-size:15px;line-height:1.55;color:#D4CDC2\">Cuando quiera historial automático en la nube con cargas sugeridas, puede probar <a href=\"https://niubision.com\" style=\"color:#FFB347\">NB Workouts</a> gratis en niubision.com, o solicitar una Evaluación 1 a 1.</p>\n    <p style=\"margin:0 0 6px;font-size:16px;font-weight:700;color:#F3EDE3\">El trabajo se ve, no se finge.</p>\n    <p style=\"margin:0 0 24px;font-size:14px;color:#D4CDC2\">Miguel Morales · Entrenador personal certificado DRD #9798-3322359</p>\n\n    <p style=\"margin:0;padding-top:16px;border-top:1px solid #2A2830;font-size:12px;line-height:1.5;color:#9E978D\">Recibe este correo porque compró NiuBision: 51 Programas (Edición Maestra) en niubision.com. Licencia de uso personal. Si necesita soporte, responda a este mensaje o escriba al WhatsApp 787-454-4038.</p>\n  </div>\n</body>\n</html>\n";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function renderLibro51Email(env, order) {
  const l = libro51DownloadLinks(env, order);
  const map = { "{{LINK_ZIP}}": l.zip, "{{LINK_APP}}": l.app, "{{LINK_TRACKER}}": l.tracker };
  let html = LIBRO51_EMAIL_HTML;
  for (const [k, v] of Object.entries(map)) html = html.split(k).join(esc(v));
  const text = [
    "Su colección de 7 libros está lista para descargar.",
    "Gracias por su compra. Aquí tiene sus enlaces privados de descarga. El paquete completo (.ZIP · 25.5 MB / 24.4 MiB) incluye los 17 archivos de la Edición Maestra: 7 libros (Guía Maestra y Selector + Volúmenes I–VI) con 51 programas y 183 hojas de sesión, en 14 PDFs (7 Edición Carta rellenable con 13,543 campos rellenables + 7 Edición Teléfono), la App HTML interactiva sin conexión, el Bono Excel de sobrecarga progresiva y LEEME.txt.",
    "Descargar la colección completa · Edición Maestra (.ZIP · 25.5 MB / 24.4 MiB): " + l.zip,
    "Descargar App HTML interactiva sin conexión: " + l.app,
    "Descargar Bono: Registro de Sobrecarga (.xlsx): " + l.tracker,
    "Cómo empezar en 3 pasos\n1. Descomprima el .ZIP y abra 00-Guia-Maestra-y-Selector. Use el selector para elegir UN programa según su meta, nivel y días disponibles.\n2. Anote el volumen (Vol. I a Vol. VI) y la página exacta que indica la tarjeta.\n3. Abra únicamente ese volumen: la Edición Teléfono en su teléfono, o la Edición Carta en la computadora con Adobe Acrobat Reader para rellenar sus registros de 4 semanas y guardarlos.\nApp HTML y Bono Excel: abra la App HTML desde Archivos o Descargas en Chrome, Safari o Edge. Importe el .xlsx en Excel o Google Sheets para registrar su sobrecarga progresiva.",
    "Precio pagado: $29.00 USD + IVU de PR 11.5 % ($3.34) = $32.34 USD total.",
    "Por tratarse de un archivo digital, todas las ventas son finales. Si algún archivo no abre o le llega dañado, responda a este correo o escriba por WhatsApp al 787-454-4038 y le enviamos una copia que funcione o, si no se puede resolver, le devolvemos el dinero.",
    "Cuando quiera historial automático en la nube con cargas sugeridas, puede probar NB Workouts gratis en niubision.com, o solicitar una Evaluación 1 a 1.",
    "El trabajo se ve, no se finge.\nMiguel Morales · Entrenador personal certificado DRD #9798-3322359",
    "Recibe este correo porque compró NiuBision: 51 Programas (Edición Maestra) en niubision.com. Licencia de uso personal. Si necesita soporte, responda a este mensaje o escriba al WhatsApp 787-454-4038."
  ].join("\n\n");
  return { subject: LIBRO51_EMAIL_SUBJECT, html, text };
}

/** Envía por Resend. Devuelve true solo si Resend aceptó el correo. Idempotency-Key evita duplicados del lado de Resend (24 h). */
async function sendResend(env, msg, idemKey, fetcher) {
  if (!env || !env.RESEND_API_KEY) { console.log(JSON.stringify({ level: "warn", ev: "libro51_mail_sin_resend", key: idemKey })); return false; }
  try {
    const r = await fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json", "idempotency-key": idemKey },
      body: JSON.stringify({
        from: env.RESEND_FROM || "Miguel Morales · NiuBision <reto@niubision.app>",
        to: [msg.to],
        reply_to: env.RESEND_REPLY_TO || "niubision@gmail.com",
        subject: msg.subject, html: msg.html, text: msg.text,
        tags: [{ name: "product", value: "libro51" }, { name: "stage", value: "delivery" }]
      })
    });
    if (!r.ok) { console.log(JSON.stringify({ level: "error", ev: "libro51_mail_error", status: r.status, key: idemKey })); return false; }
    return true;
  } catch (e) {
    console.log(JSON.stringify({ level: "error", ev: "libro51_mail_exception", key: idemKey, msg: String(e && e.message || e).slice(0, 200) }));
    return false;
  }
}

/** Manda el correo de entrega una sola vez: si ya está marcado (o la orden está revocada) no hace nada; lo marca justo después de que Resend lo acepta. */
export async function sendLibro51Delivery(env, order, now = Date.now(), fetcher = fetch) {
  if (!order || !order.sent || order.sent.delivery || order.revoked) return false;
  if (!emailOk(order.email)) return false;
  const m = renderLibro51Email(env, order);
  const ok = await sendResend(env, { to: order.email, subject: m.subject, html: m.html, text: m.text }, "libro51-" + order.sessionId + "-delivery", fetcher);
  if (!ok) return false;
  const fresh = (await getLibro51Order(env, order.sessionId)) || order;
  fresh.sent = Object.assign({}, fresh.sent, { delivery: now });
  await saveOrder(env, fresh);
  order.sent = fresh.sent;
  return true;
}

/** Cron horario: reintenta el correo de entrega si Resend falló temporalmente (órdenes no revocadas con sent.delivery = 0). */
export async function runLibro51Retries(env, nowMs, fetcher = fetch) {
  const now = Number(nowMs) || Date.now();
  const out = { ev: "cron_libro51", pending: 0, sent: 0, failed: 0 };
  if (!env || !env.STUDIO || typeof env.STUDIO.list !== "function") return out;
  let cursor;
  do {
    const page = await env.STUDIO.list({ prefix: "libro51:order:", cursor });
    for (const k of page.keys || []) {
      const order = await getLibro51Order(env, k.name.slice("libro51:order:".length));
      if (!order || order.revoked || !order.sent || order.sent.delivery) continue;
      out.pending += 1;
      if (await sendLibro51Delivery(env, order, now, fetcher)) out.sent += 1; else out.failed += 1;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  if (out.pending) console.log(JSON.stringify(out));
  return out;
}

/**
 * Reembolso (charge.refunded): revoca la orden libro51 si el cargo corresponde a una compra libro51.
 * Identifica la compra por metadata del cargo (product/kind = libro51) o por el índice libro51:pi:{payment_intent}.
 * Solo revoca con reembolso total (charge.refunded === true); un reembolso parcial no corta el acceso.
 * No borra nada: marca revoked y las descargas responden 410 acceso_revocado.
 */
export async function revokeLibro51Order(env, charge, now = Date.now(), fetcher = fetch) {
  if (!charge) return { matched: false };
  const pi = piId(charge.payment_intent);
  let sid = pi ? await env.STUDIO.get(K.pi(pi)) : null;
  if (!sid && pi && env.STRIPE_SECRET_KEY) {
    // La orden se creó antes de guardar el índice, o el índice falta: buscar la sesión de Checkout por PaymentIntent.
    try {
      const list = await stripeApi(env, "GET", "/checkout/sessions?payment_intent=" + encodeURIComponent(pi) + "&limit=1", null, fetcher);
      const s = list && list.data && list.data[0];
      if (s && isLibro51Session(s)) sid = s.id;
    } catch (e) {}
  }
  if (!sid && !isLibro51Session(charge)) return { matched: false };
  const order = sid ? await getLibro51Order(env, sid) : null;
  if (!order) return { matched: !!sid || isLibro51Session(charge), revoked: false, reason: "orden_no_encontrada" };
  if (charge.refunded === false) return { matched: true, revoked: false, reason: "reembolso_parcial" };
  if (order.revoked) return { matched: true, revoked: true, already: true };
  order.revoked = true;
  order.revokedAt = now;
  await saveOrder(env, order);
  console.log(JSON.stringify({ ev: "libro51_revoked", live: order.livemode }));
  return { matched: true, revoked: true };
}

/** Valida token + archivo y devuelve el archivo desde KV. */
export async function downloadLibro51File(env, token, file) {
  const f = Object.prototype.hasOwnProperty.call(LIBRO51_FILES, file) ? LIBRO51_FILES[file] : null;
  if (!f || !isToken(token)) return { status: 404, error: "enlace_invalido" };
  const sid = await env.STUDIO.get(K.tok(token));
  const order = sid ? await getLibro51Order(env, sid) : null;
  if (!order || order.token !== token) return { status: 404, error: "enlace_invalido" };
  if (order.revoked) return { status: 410, error: "acceso_revocado" };
  const body = await env.STUDIO.get(f.key, { type: "arrayBuffer" });
  if (!body) return { status: 503, error: "archivo_no_disponible" };
  order.downloads = (order.downloads || 0) + 1;
  await saveOrder(env, order);
  return { status: 200, body, filename: f.filename, contentType: f.contentType };
}
