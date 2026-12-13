// Reto 21 días — No esperes a enero (producto digital de entrada).
// Cobro: Stripe Checkout (pago único). Entrega: descarga privada con token + correos por Resend (bienvenida, días 1, 7, 14 y 21).
// Los PDF NO viven en el repo ni en el bundle: se suben al KV STUDIO (asset:reto21:guia.pdf / asset:reto21:tracker.pdf) con scripts/reto21-upload-pdfs.sh.
// Inerte sin STRIPE_SECRET_KEY (checkout) y sin RESEND_API_KEY (correos: quedan pendientes y el cron los reintenta).
import { stripeApi } from "./stripe.js";

export const RETO21 = {
  id: "reto21",
  cents: 1900,          // 19.00 USD lanzamiento, IVU de PR (11.5 %) incluido
  regularCents: 2700,   // 27.00 USD regular (solo se muestra tachado)
  name: "Reto 21 días — No esperes a enero · NiuBision",
  description: "21 días de estándar en diciembre: guía PDF de 10 páginas + tracker imprimible + seguimiento días 1, 7, 14 y 21."
};
export const RETO21_FILES = {
  guia: { key: "asset:reto21:guia.pdf", filename: "reto-21-dias-guia.pdf" },
  tracker: { key: "asset:reto21:tracker.pdf", filename: "reto-21-dias-tracker.pdf" }
};
const H = 3600 * 1000, D = 24 * H;
// Etapas de seguimiento después del pago (la bienvenida sale al instante desde el webhook).
export const RETO21_STAGES = [
  { id: "d1", after: D },
  { id: "d7", after: 7 * D },
  { id: "d14", after: 14 * D },
  { id: "d21", after: 21 * D }
];
const K = {
  order: (sid) => "reto21:order:" + sid,
  tok: (t) => "reto21:tok:" + t,
  active: (sid) => "reto21:active:" + sid
};
const SID_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const TOK_RE = /^[a-f0-9]{64}$/;
export const isSessionId = (s) => SID_RE.test(String(s || ""));
export const isToken = (t) => TOK_RE.test(String(t || ""));
const emailOk = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || "").trim());

export function webUrl(env) { return String((env && env.WEB_URL) || "https://niubision.com").replace(/\/$/, ""); }
export function apiUrl(env) { return String((env && env.API_PUBLIC_URL) || "https://api.niubision.com").replace(/\/$/, ""); }

/** Parámetros de Stripe Checkout (exportado para pruebas). Precio fijo del servidor: no confía en el cliente. */
export function reto21CheckoutParams(env, body) {
  const web = webUrl(env);
  const email = String((body && body.email) || "").trim();
  const meta = { product: "reto21", kind: "reto21" };
  let ids = {}; try { ids = JSON.parse((env && env.STRIPE_PRICES) || "{}"); } catch (e) {}
  const line = ids.reto21
    ? { price: ids.reto21, quantity: 1 }
    : { price_data: { currency: "usd", unit_amount: RETO21.cents, product_data: { name: RETO21.name, description: RETO21.description } }, quantity: 1 };
  return {
    mode: "payment",
    "line_items[0]": line,
    success_url: web + "/?reto21=ok&session_id={CHECKOUT_SESSION_ID}#reto-21-dias",
    cancel_url: web + "/#reto-21-dias",
    locale: "es",
    customer_email: emailOk(email) ? email : undefined,
    customer_creation: "if_required",
    submit_type: "pay",
    metadata: meta,
    payment_intent_data: { metadata: meta, description: RETO21.name }
  };
}
export async function createReto21Checkout(env, body, fetcher = fetch) {
  const s = await stripeApi(env, "POST", "/checkout/sessions", reto21CheckoutParams(env, body), fetcher);
  return { url: s.url, id: s.id, amount: (RETO21.cents / 100).toFixed(2) };
}

const hex = (u8) => [...u8].map((x) => x.toString(16).padStart(2, "0")).join("");
export function newToken() { return hex(crypto.getRandomValues(new Uint8Array(32))); }

export function isReto21Session(o) {
  const m = (o && o.metadata) || {};
  return m.product === "reto21" || m.kind === "reto21";
}
export async function getOrder(env, sid) {
  if (!isSessionId(sid)) return null;
  const raw = await env.STUDIO.get(K.order(sid));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
async function saveOrder(env, o) { await env.STUDIO.put(K.order(o.sessionId), JSON.stringify(o)); }

/** Crea la orden una sola vez por sesión de Checkout (idempotente: reintentos de Stripe o la página de gracias no duplican). */
export async function upsertPaidOrder(env, session, now = Date.now()) {
  const sid = String((session && session.id) || "");
  if (!isSessionId(sid)) throw Object.assign(new Error("sesion_invalida"), { status: 400 });
  const prev = await getOrder(env, sid);
  if (prev) return { order: prev, created: false };
  const cd = session.customer_details || {};
  const order = {
    sessionId: sid,
    email: String(cd.email || session.customer_email || "").trim().slice(0, 200),
    name: String(cd.name || "").trim().slice(0, 120),
    amount: String(((session.amount_total || RETO21.cents) / 100).toFixed(2)),
    livemode: !!session.livemode,
    paidAt: now,
    token: newToken(),
    sent: { welcome: 0, d1: 0, d7: 0, d14: 0, d21: 0 },
    downloads: 0
  };
  await saveOrder(env, order);
  await env.STUDIO.put(K.tok(order.token), sid);
  await env.STUDIO.put(K.active(sid), "1");
  return { order, created: true };
}

export function downloadLinks(env, order) {
  const base = apiUrl(env) + "/api/reto21/download?token=" + order.token + "&file=";
  return { guia: base + "guia", tracker: base + "tracker" };
}

// ---- Correos (texto aprobado por Miguel, palabra por palabra) ----
export const RETO21_EMAILS = {
  welcome: {
    subject: "Tu Día 1 es hoy. No esperes a enero.",
    body: [
      "Bienvenido al estándar.",
      "Acabas de hacer lo que la mayoría no hace en diciembre: empezar. Descarga tu guía y tu tracker, elige tu nivel (principiante o intermedio) y agenda tu primera sesión con día y hora escritos. Lo que se agenda, se hace.",
      "Tres reglas para estos 21 días:\n1. 30 minutos bastan. Si el día explota, versión mínima de 10 minutos. Nunca cero.\n2. Proteína primero. Después, disfruta diciembre sin culpa.\n3. Si fallas un día, mañana ejecutas el que toca. Sin castigo, sin drama.",
      "Meta: 17 de 21 días marcados. No perfecto: presente.",
      "El trabajo se ve. No se finge.",
      "— Miguel Morales, NiuBision\nVisión brutal. Trabajo real."
    ]
  },
  d1: {
    subject: "Día 1: Sesión A. Sin negociar.",
    body: [
      "Hoy no necesitas motivación. Necesitas 30 minutos y la Sesión A.",
      "Calienta 5 minutos, ejecuta con técnica y marca tu tracker esta noche: entrenamiento, hábito (proteína primero en cada comida) y tu porqué en una línea.",
      "El primer día no define tu físico. Define tu identidad: eres de los que empiezan.",
      "— Miguel"
    ]
  },
  d7: {
    subject: "7 días. Revisa tu tracker con honestidad.",
    body: [
      "Semana 1 cerrada. Hoy es descanso activo: estira 10 minutos y mira tu tracker.",
      "¿Cuántos días marcaste? Si son 5 o más, vas ganando. Si son menos, no te castigues: ajusta. ¿La hora de sesión funciona? ¿La versión de casa te salva los días duros? El estándar se sostiene ajustando el trabajo, no bajándolo.",
      "Semana 2 sube un poco: una o dos reps más, o carga pequeña. La repetición construye lo que la emoción promete.",
      "— Miguel"
    ]
  },
  d14: {
    subject: "14 días. Ya no es un reto, es tu sistema.",
    body: [
      "Dos semanas de estándar. La proteína primero ya no la piensas: la haces. Las sesiones ya tienen hora. Eso es identidad, no fuerza de voluntad.",
      "Hoy planifica la semana 3 por escrito: días y horas de las tres sesiones. Y protege tu sueño esta semana: recuperar también es entrenar.",
      "Recta final. No aflojes.",
      "— Miguel"
    ]
  },
  d21: {
    subject: "Día 21: prueba tu progreso.",
    body: [
      "Hoy repites la Sesión A y la comparas con tu Día 1: reps, carga, técnica, energía. Escribe tres hechos: qué mejoró, qué hábito se quedó y qué sigue.",
      "Llegaste a donde la mayoría solo promete llegar en enero. Tú ya tienes ritmo, sistema y evidencia.",
      "¿El siguiente paso? Seguir el contenido gratuito de NiuBision y guardar el Banco del estándar. Y cuando quieras profundizar con un programa completo o dirección personal, en niubision.com está la ruta. Sin presión: el estándar se sostiene todos los días, y tú ya empezaste.",
      "Visión brutal. Trabajo real. El trabajo se ve. No se finge.",
      "— Miguel Morales, NiuBision"
    ]
  }
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const FOOT = "Recibes este correo porque compraste el Reto 21 días en niubision.com. ¿Dudas? Responde a este correo.";

export function renderEmail(env, stage, order) {
  const e = RETO21_EMAILS[stage];
  if (!e) throw new Error("etapa_desconocida");
  const links = stage === "welcome" ? downloadLinks(env, order) : null;
  const text = e.body.join("\n\n")
    + (links ? "\n\nDescarga tu guía (PDF, 10 páginas): " + links.guia + "\nDescarga tu tracker imprimible (PDF): " + links.tracker : "")
    + "\n\n" + FOOT;
  const p = (s) => '<p style="margin:0 0 16px;font-size:16px;line-height:1.55;color:#F3EDE3">' + esc(s).replace(/\n/g, "<br>") + "</p>";
  const btn = (href, label) => '<a href="' + esc(href) + '" style="display:block;margin:0 0 12px;padding:14px 18px;border-radius:999px;background:#FF8A1F;color:#0A0A0B;font-weight:700;font-size:16px;text-decoration:none;text-align:center">' + esc(label) + "</a>";
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#0E0D10;font-family:Segoe UI,Helvetica,Arial,sans-serif">'
    + '<div style="max-width:560px;margin:0 auto;padding:32px 22px">'
    + '<p style="margin:0 0 22px;font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:#FFB347;font-weight:700">NiuBision · Reto 21 días</p>'
    + (links ? '<div style="margin:0 0 26px">' + btn(links.guia, "Descargar la guía (PDF · 10 páginas)") + btn(links.tracker, "Descargar el tracker imprimible (PDF)") + "</div>" : "")
    + e.body.map(p).join("")
    + '<p style="margin:28px 0 0;padding-top:16px;border-top:1px solid #2A2830;font-size:12px;line-height:1.5;color:#D4CDC2">' + esc(FOOT) + "</p>"
    + "</div></body></html>";
  return { subject: e.subject, text, html };
}

/** Envía por Resend. Devuelve true solo si Resend aceptó el correo. Idempotency-Key evita duplicados del lado de Resend (24 h). */
export async function sendResend(env, msg, idemKey, fetcher = fetch) {
  if (!env || !env.RESEND_API_KEY) { console.log(JSON.stringify({ level: "warn", ev: "reto21_mail_sin_resend", key: idemKey })); return false; }
  try {
    const r = await fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json", "idempotency-key": idemKey },
      body: JSON.stringify({
        from: env.RESEND_FROM || "Miguel Morales · NiuBision <reto@niubision.app>",
        to: [msg.to],
        reply_to: env.RESEND_REPLY_TO || "niubision@gmail.com",
        subject: msg.subject, html: msg.html, text: msg.text,
        tags: [{ name: "product", value: "reto21" }, { name: "stage", value: msg.stage }]
      })
    });
    if (!r.ok) { console.log(JSON.stringify({ level: "error", ev: "reto21_mail_error", status: r.status, key: idemKey })); return false; }
    return true;
  } catch (e) {
    console.log(JSON.stringify({ level: "error", ev: "reto21_mail_exception", key: idemKey, msg: String(e && e.message || e).slice(0, 200) }));
    return false;
  }
}

/** Manda una etapa una sola vez: si ya está marcada no hace nada; la marca justo después de que Resend la acepta. */
export async function sendStage(env, order, stage, now = Date.now(), fetcher = fetch) {
  if (!order || !order.sent || order.sent[stage]) return false;
  if (!emailOk(order.email)) return false;
  const m = renderEmail(env, stage, order);
  const ok = await sendResend(env, { to: order.email, subject: m.subject, html: m.html, text: m.text, stage }, "reto21-" + order.sessionId + "-" + stage, fetcher);
  if (!ok) return false;
  const fresh = (await getOrder(env, order.sessionId)) || order;
  fresh.sent = Object.assign({}, fresh.sent, { [stage]: now });
  await saveOrder(env, fresh);
  order.sent = fresh.sent;
  return true;
}

/** Qué toca ahora: la bienvenida si falta; si no, solo la etapa vencida más reciente (las viejas se saltan para no mandar 3 correos de golpe). */
export function dueStage(order, now = Date.now()) {
  if (!order || !order.sent) return { stage: null, skip: [] };
  if (!order.sent.welcome) return { stage: "welcome", skip: [] };
  const due = RETO21_STAGES.filter((s) => !order.sent[s.id] && now >= order.paidAt + s.after);
  if (!due.length) return { stage: null, skip: [] };
  return { stage: due[due.length - 1].id, skip: due.slice(0, -1).map((s) => s.id) };
}
const done = (o) => !!(o && o.sent && o.sent.d21);

/** Cron horario: revisa compradores activos y manda lo que toca. */
export async function runReto21Followups(env, nowMs, fetcher = fetch) {
  const now = Number(nowMs) || Date.now();
  const out = { ev: "cron_reto21", active: 0, sent: 0, skipped: 0, failed: 0 };
  if (!env || !env.STUDIO || typeof env.STUDIO.list !== "function") return out;
  let cursor;
  do {
    const page = await env.STUDIO.list({ prefix: "reto21:active:", cursor });
    for (const k of page.keys || []) {
      const sid = k.name.slice("reto21:active:".length);
      const order = await getOrder(env, sid);
      if (!order || order.revoked || done(order)) { await env.STUDIO.delete(k.name); continue; }
      out.active += 1;
      const { stage, skip } = dueStage(order, now);
      if (!stage) continue;
      if (skip.length) {
        const s = Object.assign({}, order.sent); for (const id of skip) s[id] = -now; order.sent = s; await saveOrder(env, order); out.skipped += skip.length;
      }
      if (await sendStage(env, order, stage, now, fetcher)) out.sent += 1; else out.failed += 1;
      if (done(order)) await env.STUDIO.delete(k.name);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  console.log(JSON.stringify(out));
  return out;
}

/** Valida token + archivo y devuelve el PDF desde KV. */
export async function reto21Download(env, token, file) {
  const f = RETO21_FILES[file];
  if (!f || !isToken(token)) return { status: 404, error: "enlace_invalido" };
  const sid = await env.STUDIO.get(K.tok(token));
  const order = sid ? await getOrder(env, sid) : null;
  if (!order || order.token !== token) return { status: 404, error: "enlace_invalido" };
  if (order.revoked) return { status: 410, error: "acceso_revocado" };
  const body = await env.STUDIO.get(f.key, { type: "arrayBuffer" });
  if (!body) return { status: 503, error: "archivo_no_disponible" };
  order.downloads = (order.downloads || 0) + 1;
  await saveOrder(env, order);
  return { status: 200, body, filename: f.filename };
}
