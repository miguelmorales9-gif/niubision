import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

// Regresión: el script del Reto 21 días cerraba con "<\/script>", que el navegador NO toma como cierre.
// El bloque quedaba sin cerrar, no se ejecutaba y el botón «Empieza hoy — $19» no hacía nada.
// Se revisa la fuente web/*.html (el build la copia tal cual); no se reconstruye dist aquí para no chocar con otras pruebas en paralelo.

function inlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while ((m = re.exec(html))) if (!/\bsrc=/i.test(m[1]) && !/ld\+json/i.test(m[1])) out.push(m[2]);
  return out;
}

test("web: ningún cierre de <script> escapado en las páginas publicadas", () => {
  for (const f of readdirSync("web").filter((f) => f.endsWith(".html"))) {
    assert.ok(!/<\\\/script/i.test(readFileSync("web/" + f, "utf8")), f + " tiene <\\/script>");
  }
});

test("web: todos los scripts inline compilan (sin errores de sintaxis)", () => {
  const html = readFileSync("web/index.html", "utf8");
  const scripts = inlineScripts(html);
  assert.ok(scripts.length >= 4);
  scripts.forEach((src, i) => assert.doesNotThrow(() => new Function(src), "script inline #" + i));
});

test("web: el script del Reto 21 días queda cerrado y enlaza el botón de compra", () => {
  const html = readFileSync("web/index.html", "utf8");
  const r21 = inlineScripts(html).find((s) => s.includes("r21Buy"));
  assert.ok(r21, "el script del Reto está dentro de un <script>…</script> bien cerrado");
  assert.match(r21, /buy\.addEventListener\("click"/);
  assert.match(r21, /\/reto21\/checkout/);
  assert.ok(!r21.includes("</body>"), "el script no se traga el resto de la página");
});
