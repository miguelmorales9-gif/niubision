// ESTÁNDAR 7 (/estandar-7/): clic en descargar el PDF = Lead (+ GuideDownload) del Pixel, con UTMs. Solo navegador.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const R = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const HTML = R("web/estandar-7/index.html");
const scripts = [...HTML.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map((m) => m[2]);
const TRACK = scripts.find((s) => s.includes("__nbE7Lead"));

function page({ search = "", fbq = true } = {}) {
  const calls = [], listeners = [];
  const ctx = {
    console, JSON, Date, Math, String, RegExp, URLSearchParams,
    crypto: { randomUUID: () => "uuid-" + Math.random().toString(36).slice(2, 10) },
    location: { search, href: "https://niubision.com/estandar-7/" + search },
    document: { addEventListener: (type, f, capture) => listeners.push({ type, f, capture }) }
  };
  if (fbq) ctx.fbq = (...a) => calls.push(a);
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(TRACK, ctx);
  const pdfLink = { getAttribute: () => "/estandar-7/estandar-7-niubision.pdf", closest(sel) { return sel === "a[href]" ? this : null; } };
  const otherLink = { getAttribute: () => "/libro/?utm_source=estandar7", closest(sel) { return sel === "a[href]" ? this : null; } };
  const fire = (link, type = "click", button = 0) => {
    const ev = { type, button, target: { nodeType: 1, closest: (sel) => link.closest(sel) }, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const l of listeners.filter((l) => l.type === type)) l.f(ev);
    return ev;
  };
  return { calls, listeners, fire, pdfLink, otherLink, ev: (name) => calls.filter((c) => c[1] === name) };
}

test("ESTÁNDAR 7: Pixel 1375176789691059 una sola vez (init + PageView) y script de descarga presente", () => {
  assert.equal((HTML.match(/fbq\('init'/g) || []).length, 1);
  assert.equal((HTML.match(/fbq\('track', 'PageView'\)/g) || []).length, 1);
  assert.match(HTML, /fbq\('init', '1375176789691059'\)/);
  assert.ok(TRACK, "script de Lead presente");
  assert.equal(scripts.filter((s) => s.includes("__nbE7Lead")).length, 1);
  for (const s of scripts) assert.doesNotThrow(() => new Function(s));
  assert.match(HTML, /id="descargar" href="\/estandar-7\/estandar-7-niubision\.pdf" download=/);
  assert.ok(!/preventDefault\s*\(|returnValue/.test(TRACK), "nunca bloquea la descarga");
});

test("ESTÁNDAR 7: clic en descargar = un Lead con eventID lead.<uuid>, GuideDownload y UTMs; la descarga no se bloquea", () => {
  const p = page({ search: "?utm_source=instagram&utm_medium=dm&utm_campaign=estandar7&utm_content=palabra_clave&utm_term=reto" });
  const ev = p.fire(p.pdfLink);
  assert.equal(ev.defaultPrevented, false);
  const lead = p.ev("Lead");
  assert.equal(lead.length, 1);
  assert.equal(lead[0][0], "track");
  assert.deepEqual(JSON.parse(JSON.stringify(lead[0][2])), { content_name: "ESTANDAR 7", content_category: "guia_gratis", content_ids: ["estandar-7"], value: 0, currency: "USD", utm_source: "instagram", utm_medium: "dm", utm_campaign: "estandar7", utm_content: "palabra_clave", utm_term: "reto" });
  assert.match(lead[0][3].eventID, /^lead\./);
  const gd = p.ev("GuideDownload");
  assert.equal(gd.length, 1);
  assert.equal(gd[0][0], "trackCustom");
  assert.deepEqual(JSON.parse(JSON.stringify(gd[0][2])), JSON.parse(JSON.stringify(lead[0][2])));
  assert.equal(p.ev("Purchase").length + p.ev("InitiateCheckout").length, 0);
  // Mismo clic visto otra vez (listener duplicado): no dispara de nuevo.
  for (const l of p.listeners.filter((l) => l.type === "click")) l.f(ev);
  assert.equal(p.ev("Lead").length, 1);
  // Un clic nuevo sí cuenta.
  p.fire(p.pdfLink);
  assert.equal(p.ev("Lead").length, 2);
  assert.notEqual(p.ev("Lead")[0][3].eventID, p.ev("Lead")[1][3].eventID);
  // Clic central (abrir en pestaña nueva).
  p.fire(p.pdfLink, "auxclick", 1);
  assert.equal(p.ev("Lead").length, 3);
});

test("ESTÁNDAR 7: sin UTMs no se inventan; otros enlaces no disparan; sin fbq no falla", () => {
  const p = page();
  p.fire(p.otherLink);
  p.fire({ closest: () => null });
  assert.equal(p.calls.length, 0);
  p.fire(p.pdfLink);
  assert.equal(p.ev("Lead").length, 1);
  assert.deepEqual(Object.keys(p.ev("Lead")[0][2]).sort(), ["content_category", "content_ids", "content_name", "currency", "value"]);
  const q = page({ fbq: false, search: "?utm_source=facebook" });
  const ev = q.fire(q.pdfLink);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(q.calls.length, 0);
});
