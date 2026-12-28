import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BOOTSTRAP } from "../public/js/bootstrap-assets.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");
const LOADER = fs.readFileSync(path.join(ROOT, "public", "js", "bootstrap-loader.js"), "utf8");
const THEME = fs.readFileSync(path.join(ROOT, "public", "css", "bootstrap-theme.css"), "utf8");

function assertSri48(value, label) {
  assert.ok(value.startsWith("sha384-"), `${label} empieza por sha384-`);
  const b64 = value.slice("sha384-".length);
  assert.match(b64, /^[A-Za-z0-9+/]+={0,2}$/, `${label} es base64`);
  assert.equal(Buffer.from(b64, "base64").length, 48, `${label} decodifica a 48 bytes`);
  assert.equal(Buffer.from(b64, "base64").toString("base64"), b64, `${label} re-decodifica igual`);
}

test("RF-35: BOOTSTRAP trae css, jquery y bundle con SRI sha384 de 48 bytes", () => {
  assert.deepEqual(Object.keys(BOOTSTRAP).sort(), ["bundle", "css", "jquery"]);
  for (const key of ["css", "jquery", "bundle"]) {
    assertSri48(BOOTSTRAP[key].integrity, key);
  }
});

test("RF-35: URLs https de cdn.jsdelivr.net con versión fijada (sin @latest ni rangos)", () => {
  assert.equal(BOOTSTRAP.css.href, "https://cdn.jsdelivr.net/npm/bootstrap@4.6.2/dist/css/bootstrap.min.css");
  assert.equal(BOOTSTRAP.jquery.src, "https://cdn.jsdelivr.net/npm/jquery@3.5.1/dist/jquery.slim.min.js");
  assert.equal(BOOTSTRAP.bundle.src, "https://cdn.jsdelivr.net/npm/bootstrap@4.6.2/dist/js/bootstrap.bundle.min.js");
  for (const url of [BOOTSTRAP.css.href, BOOTSTRAP.jquery.src, BOOTSTRAP.bundle.src]) {
    assert.ok(url.startsWith("https://cdn.jsdelivr.net/"), url);
    assert.doesNotMatch(url, /@latest|[\^~*><=]|\d+\.\d+\.\d+\s*-\s*\d+/, "sin rangos");
    assert.doesNotMatch(url, /@\d+\.\d+\.\d+[^\d/]/, "sin sufijos de rango tras la versión");
    assert.match(url, /@\d+\.\d+\.\d+\//, "versión exacta fijada");
  }
});

test("RF-35: index.html contiene exactamente el href y el integrity del CSS, antes que el resto", () => {
  const link = `<link rel="stylesheet" href="${BOOTSTRAP.css.href}" integrity="${BOOTSTRAP.css.integrity}" crossorigin="anonymous">`;
  assert.ok(INDEX.includes(link), "enlace exacto del CSS con SRI y crossorigin");
  assert.ok(INDEX.includes('<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>'), "preconnect a jsDelivr");
  const bsPos = INDEX.indexOf(BOOTSTRAP.css.href);
  const stylesPos = INDEX.indexOf('href="css/styles.css"');
  const themePos = INDEX.indexOf('href="css/bootstrap-theme.css"');
  const iconsPos = INDEX.indexOf("uicons-regular-rounded.css");
  assert.ok(bsPos >= 0 && bsPos < iconsPos, "Bootstrap va antes de los iconos");
  assert.ok(bsPos < stylesPos, "Bootstrap va antes de styles.css");
  assert.ok(stylesPos >= 0 && themePos > stylesPos, "bootstrap-theme.css va después de styles.css");
  assert.doesNotMatch(INDEX, /<script[^>]+(jquery|bootstrap)/i, "sin JS de Bootstrap en el HTML");
});

test("RF-35: bootstrap-loader inyecta jQuery antes que el bundle, con SRI y singleton", () => {
  assert.match(LOADER, /export function loadBootstrapJs\(/, "exporta loadBootstrapJs");
  const jq = LOADER.indexOf("BOOTSTRAP.jquery");
  const bundle = LOADER.indexOf("BOOTSTRAP.bundle");
  assert.ok(jq >= 0 && bundle > jq, "jQuery se inyecta antes que el bundle");
  assert.match(LOADER, /integrity/, "usa integrity");
  assert.match(LOADER, /crossorigin/, "usa crossorigin");
  assert.match(LOADER, /anonymous/, "crossorigin anonymous");
  assert.ok(LOADER.includes("pendingPromise") || LOADER.includes("pending"), "promesa única reutilizable");
});

test("RF-35: bootstrap-theme.css puentea los componentes con variables del tema y bloques gemelos de oscuro", () => {
  for (const sel of [".btn-primary", ".btn-outline-primary", ".btn-secondary", ".btn-outline-secondary", ".btn-danger", ".btn-success", ".btn-light", ".btn-link", ".form-control", ".custom-select", ".custom-control", ".custom-switch", ".input-group-text", ".card", ".list-group-item", ".table", ".badge-primary", ".badge-secondary", ".badge-success", ".badge-danger", ".badge-warning", ".badge-info", ".badge-dark", ".badge-light", ".alert-success", ".alert-info", ".alert-warning", ".alert-danger", ".progress", ".progress-bar", ".nav-pills", ".nav-tabs", ".page-link", ".breadcrumb", ".modal-content", ".modal-header", ".modal-footer", ".close", ".dropdown-menu", ".toast", ".jumbotron", ".navbar", ".spinner-border"]) {
    assert.ok(THEME.includes(sel), `puente para ${sel}`);
  }
  assert.match(THEME, /var\(--blue/, "usa --blue");
  assert.match(THEME, /var\(--ok/, "usa --ok");
  assert.match(THEME, /var\(--bad/, "usa --bad");
  assert.match(THEME, /var\(--warn/, "usa --warn");
  assert.match(THEME, /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)/, "bloque de oscuro por sistema");
  assert.ok(THEME.includes(':root:not([data-theme="light"])'), "oscuro sin tema light forzado");
  assert.ok(THEME.includes(':root[data-theme="dark"]'), "oscuro con tema dark forzado");
  assert.match(THEME, /prefers-reduced-motion/, "respeta movimiento reducido");
});
