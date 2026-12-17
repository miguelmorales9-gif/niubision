import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";

execFileSync("bash", ["scripts/build-split.sh"], { env: { ...process.env, NB_ENV: "production" }, stdio: "ignore" });
const web = readFileSync("dist/web/index.html", "utf8");
const app = readFileSync("dist/app/index.html", "utf8");
const ld = (s) => { const t = '<script type="application/ld+json">'; const i = s.indexOf(t + '{"@context"'); return JSON.parse(s.slice(i + t.length, s.indexOf("</script>", i))); };

test("web JSON-LD: un solo nodo para Workouts, precios reales", () => {
  const g = ld(web)["@graph"];
  const nfw = g.filter((n) => String(n.url || "").startsWith("https://workouts.niubision.app"));
  assert.equal(nfw.length, 1);
  assert.deepEqual(nfw[0].offers.map((o) => o.price), ["0", "11.14", "66.89", "143.84"]);
  const biz = g.find((n) => n["@id"] === "https://niubision.com/#business");
  const prices = biz.hasOfferCatalog.itemListElement.map((o) => o.price).filter(Boolean);
  for (const p of ["43.49", "108.16", "143.84", "219.66"]) assert.ok(prices.includes(p), p);
});

test("sin reseñas ni ratings inventados", () => {
  for (const s of [web, app]) assert.ok(!/aggregateRating|"Review"/.test(s));
});

test("app: un solo h1 y 404 real", () => {
  assert.equal((app.match(/<h1[\s>]/g) || []).length, 1);
  assert.ok(existsSync("dist/app/404.html"));
  const nf = readFileSync("dist/app/404.html", "utf8");
  assert.match(nf, /noindex/);
  assert.match(nf, /href="https:\/\/niubision\.app\/"/);
});

test("producción indexable, canonical propio", () => {
  assert.match(web, /<link rel="canonical" href="https:\/\/niubision\.com\/">/);
  assert.match(app, /<link rel="canonical" href="https:\/\/niubision\.app\/">/);
  assert.match(app, /content="index, follow/);
  assert.match(readFileSync("dist/app/robots.txt", "utf8"), /Sitemap: https:\/\/niubision\.app\/sitemap\.xml/);
});

test("Instagram @niubision: enlace accesible y en sameAs", () => {
  for (const s of [web, app]) {
    assert.match(s, /<a href="https:\/\/www\.instagram\.com\/niubision\/" target="_blank" rel="noopener[^"]*" aria-label="Instagram[^"]*"/);
  }
  const biz = ld(web)["@graph"].find((n) => n["@id"] === "https://niubision.com/#business");
  assert.ok(biz.sameAs.includes("https://www.instagram.com/niubision/"));
  assert.ok(readFileSync("app/app.js", "utf8").includes("Abrir Instagram"));
});

test("web: páginas legales en sitemap y dist", () => {
  const sm = readFileSync("dist/web/sitemap.xml", "utf8");
  for (const path of ["/cancelacion", "/privacidad", "/terminos"]) {
    assert.ok(sm.includes(`https://niubision.com${path}`), path);
    assert.ok(existsSync(`dist/web${path}.html`), path + ".html");
  }
  const priv = readFileSync("dist/web/privacidad.html", "utf8");
  const terms = readFileSync("dist/web/terminos.html", "utf8");
  for (const s of [priv, terms]) {
    assert.match(s, /NiuBision, nombre comercial de Miguel Morales/);
    assert.match(s, /Arecibo/);
    assert.match(s, /niubision@gmail\.com/);
    assert.match(s, /wa\.me\/17874544038/);
    assert.ok(!/Grabaciones|voz del coach|Fotos y video de cada/.test(s));
  }
  assert.match(priv, /Face ID \/ passkeys/);
  assert.match(terms, /Face ID \/ passkeys/);
  assert.match(priv, /9798-3322359/);
});

test("seo-nov5: meta longitud, lang es-PR, Person/Business enriquecidos, legales con OG", () => {
  assert.match(web, /<html lang="es-PR">/);
  const title = web.match(/<title>([^<]+)<\/title>/)[1];
  const desc = web.match(/name="description" content="([^"]+)"/)[1];
  assert.ok(title.length <= 55, title.length);
  assert.ok(desc.length <= 155, desc.length);
  const g = ld(web)["@graph"];
  const person = g.find((n) => n["@type"] === "Person");
  assert.match(person.description, /Veterano del Ejército/);
  assert.match(person.description, /diez años/);
  const biz = g.find((n) => n["@id"] === "https://niubision.com/#business");
  assert.ok(biz["@type"].includes("ProfessionalService"));
  assert.equal(biz.legalName, "Miguel Morales");
  assert.ok(biz.contactPoint?.telephone === "+17874544038");
  assert.ok(existsSync("dist/web/llms.txt"));
  const priv = readFileSync("dist/web/privacidad.html", "utf8");
  assert.match(priv, /property="og:title"/);
  assert.match(priv, /<html lang="es-PR">/);
  assert.match(app, /hreflang="es-PR"/);
  assert.doesNotMatch(app, /facebook\.com\/NiuBision"/);
  assert.match(app, /workouts\.niubision\.app/);
});

test("product snippets: todo Product tiene offers, review o aggregateRating (Search Console)", () => {
  const products = [];
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== "object") return;
    const t = [].concat(o["@type"] || []);
    if (t.some((x) => /Product$/.test(String(x)))) products.push(o);
    Object.values(o).forEach(walk);
  };
  for (const s of [web, app]) {
    for (const m of s.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) walk(JSON.parse(m[1]));
  }
  assert.ok(products.length >= 1, "se esperaba el Product del Reto 21 días");
  for (const p of products) {
    assert.ok(p.offers || p.review || p.aggregateRating, `Product sin offers: ${p.name}`);
    if (p.offers) {
      for (const o of [].concat(p.offers)) {
        assert.match(String(o.price), /^\d+(\.\d{1,2})?$/);
        assert.equal(o.priceCurrency, "USD");
      }
    }
  }
  const reto = products.find((p) => /Reto 21 días/.test(p.name));
  assert.equal(reto.offers.price, "19.00");
});
