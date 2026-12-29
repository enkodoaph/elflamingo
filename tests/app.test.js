import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = fs.readFileSync(path.join(ROOT, "public", "js", "app.js"), "utf8");
const ALERTS = fs.readFileSync(path.join(ROOT, "public", "js", "alerts.js"), "utf8");
const CSS = fs.readFileSync(path.join(ROOT, "public", "css", "styles.css"), "utf8");
const INDEX = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");
const mobileCss = CSS.slice(CSS.indexOf("@media(max-width:760px)"));

/* RF-30: el detalle conecta #reserveBtn con promptFields, la validación de
 * reservations.js, el límite por sesión, store.createReservation y el
 * enlace de WhatsApp de la tienda ya resuelto en showDetail. */
test("RF-30: app.js importa lo necesario de alerts.js y reservations.js", () => {
  assert.match(APP, /import\s*\{[^}]*\bpromptFields\b[^}]*\}\s*from\s*"\.\/alerts\.js"/, "promptFields desde alerts.js");
  assert.match(APP, /import\s*\{[^}]*\bshowAlert\b[^}]*\}\s*from\s*"\.\/alerts\.js"/, "showAlert desde alerts.js");
  for (const fn of ["validateReservationInput", "allowReservation", "waLinkForPhone", "reservationErrorMessage"]) {
    assert.match(APP, new RegExp(`import\\s*\\{[^}]*\\b${fn}\\b[^}]*\\}\\s*from\\s*"\\.\\/reservations\\.js"`), `${fn} desde reservations.js`);
  }
});

test("RF-30: showDetail conecta #reserveBtn y pide teléfono y nombre con el aviso de uso", () => {
  assert.ok(APP.includes('getElementById("reserveBtn")'), "conecta #reserveBtn");
  assert.ok(APP.includes("promptFields("), "abre la ventana con promptFields");
  assert.ok(
    APP.includes("Usaremos tu teléfono solo para contactarte sobre este producto. Al continuar aceptas que te contactemos por este medio."),
    "texto de aviso exacto",
  );
  const phoneField = APP.slice(APP.indexOf('id: "phone"'), APP.indexOf('id: "phone"') + 220);
  assert.match(phoneField, /inputmode:\s*"tel"/, "teléfono con inputmode tel");
  assert.match(phoneField, /autocomplete:\s*"tel"/, "teléfono con autocomplete tel");
  assert.match(phoneField, /required:\s*true/, "teléfono obligatorio");
  assert.ok(APP.includes('id: "name"'), "campo de nombre");
  assert.ok(APP.includes('confirmText: "Apartar"'), "botón de confirmación «Apartar»");
});

test("RF-30: valida y vuelve a pedir, respeta el límite, guarda deshabilitando el botón y avisa el error", () => {
  const iPrompt = APP.indexOf("promptFields(");
  const iValidate = APP.indexOf("validateReservationInput(");
  const iAllow = APP.indexOf("allowReservation(");
  const iDisabled = APP.indexOf(".disabled = true");
  const iCreate = APP.indexOf("store.createReservation(");
  const iEnabled = APP.indexOf(".disabled = false");
  assert.ok(iPrompt > 0 && iValidate > iPrompt, "promptFields antes de validateReservationInput");
  assert.ok(APP.includes("while (true)"), "bucle de re-pregunta");
  assert.ok(APP.includes("Volver a intentarlo"), "tras el error se vuelve a intentar");
  assert.ok(iAllow > iValidate, "allowReservation después de validar");
  assert.ok(iDisabled > 0 && iCreate > iDisabled, "deshabilita el botón antes de guardar");
  assert.ok(iEnabled > iCreate, "rehabilita el botón al terminar de guardar");
  assert.match(APP, /createReservation\(p,\s*\{[^}]*phone:[^}]*name:/, "createReservation(producto, { phone, name })");
  assert.ok(APP.includes("reservationErrorMessage("), "el error se traduce con reservationErrorMessage");
  assert.match(APP, /type:\s*"warning"[^}]*reservationErrorMessage\(/, "advertencia con reservationErrorMessage");
});

test("RF-30: al guardar muestra el éxito y ofrece WhatsApp de la tienda solo si hay número resuelto", () => {
  assert.ok(APP.includes("apartamos «"), "mensaje de éxito con el producto entre comillas");
  assert.ok(APP.includes("para ti. Te contactaremos pronto."), "cierre del mensaje de éxito");
  assert.ok(APP.includes('confirmText: waLink ? "Avisar por WhatsApp" : "Aceptar"'), "Avisar por WhatsApp o solo Aceptar");
  assert.ok(APP.includes('cancelText: "Cerrar"'), "botón Cerrar con WhatsApp");
  assert.ok(APP.includes("waLinkForPhone(whatsapp, APP.defaultCountryCode,"), "enlace con el WhatsApp ya resuelto y el código por defecto");
  assert.ok(APP.includes('Hola, aparté "'), "mensaje de WhatsApp de apartado");
  assert.ok(APP.includes("Mi teléfono: "), "el mensaje incluye el teléfono del visitante");
  assert.ok(APP.includes('window.open(waLink, "_blank", "noopener")'), "abre el chat en pestaña nueva");
});

test("RF-30: alerts.js pinta el autocomplete del campo", () => {
  assert.ok(ALERTS.includes('setAttribute("autocomplete", field.autocomplete)'), "autocomplete con setAttribute");
});

/* RF-31: con sesión admin, app.js escucha los apartados nuevos, pinta la
 * insignia (Panel y pestaña) y anuncia cada llegada; al salir, cancela. */
test("RF-31: app.js arranca el listener con la sesión admin y lo cancela al salir", () => {
  assert.ok(APP.includes("store.watchNewReservations("), "listener en vivo");
  assert.ok(APP.includes("startReservationsListener"), "arranque con sesión");
  assert.ok(APP.includes("stopReservationsListener"), "cancelación al cerrar sesión");
  assert.match(APP, /newReservationsCount/, "conteo del listener");
  assert.ok(APP.includes("[data-reservations-badge]"), "pinta todas las insignias");
  assert.ok(APP.includes("Nuevo apartado: ${"), "toast de llegada con el producto");
  assert.ok(APP.includes("newReservationsBadgeHTML(newReservationsCount)"), "insignia inicial en el enlace Panel");
  assert.ok(APP.includes("newReservationsCount: () => newReservationsCount"), "el conteo llega al panel por ctx");
});

test("RF-30: styles.css da al botón Apartar un estilo secundario de al menos 44 px y la barra móvil lado a lado", () => {
  assert.ok(CSS.indexOf(".btn.reserve") >= 0, "hay regla .btn.reserve");
  const reserveRule = CSS.slice(CSS.indexOf(".btn.reserve"), CSS.indexOf(".btn.reserve") + 320);
  assert.match(reserveRule, /min-height:\s*44px/, "Apartar de al menos 44 px");
  assert.match(reserveRule, /var\(--blue\)/, "Apartar secundario en azul del tema");
  assert.ok(CSS.includes(".detail-actions"), "contenedor de acciones del detalle");
  const bar = mobileCss.slice(mobileCss.indexOf(".detail-actions"));
  assert.ok(bar.includes("position:fixed"), "barra inferior fija en móvil");
  const barBtn = bar.slice(bar.indexOf(".detail-actions .btn"), bar.indexOf(".detail-actions .btn") + 200);
  assert.match(barBtn, /flex:\s*1/, "los dos botones ocupan partes iguales");
});

/* RF-32: contar vistas en el detalle y mostrar «Más vistos» en el inicio. */
test("RF-32: app.js importa lo necesario de popularity.js y views.js", () => {
  for (const fn of ["shouldCountView", "markViewed", "pickTop", "VIEW_DELAY_MS"]) {
    assert.match(APP, new RegExp(`import\\s*\\{[^}]*\\b${fn}\\b[^}]*\\}\\s*from\\s*"\\.\\/popularity\\.js"`), `${fn} desde popularity.js`);
  }
  assert.match(APP, /import\s*\{[^}]*\btopViewedHTML\b[^}]*\}\s*from\s*"\.\/views\.js"/, "topViewedHTML desde views.js");
  assert.match(APP, /import\s*\{[^}]*\bactiveFilterCount\b[^}]*\}\s*from\s*"\.\/filters\.js"/, "activeFilterCount desde filters.js");
});

test("RF-32: showDetail programa el conteo a los VIEW_DELAY_MS, una vez por sesión y nunca con admin", () => {
  const detail = APP.slice(APP.indexOf("async function showDetail"), APP.indexOf("/* ---------- Arranque"));
  assert.ok(detail.includes("setTimeout("), "programa un temporizador");
  assert.ok(detail.includes("VIEW_DELAY_MS"), "con el retardo de popularity.js (2 segundos)");
  assert.ok(detail.includes("sessionStorage"), "con sessionStorage");
  assert.ok(detail.includes("shouldCountView("), "consulta shouldCountView");
  assert.ok(detail.includes("Boolean(user)"), "pasa si hay admin con sesión");
  const iRegister = detail.indexOf("store.registerView(");
  const iMark = detail.indexOf("markViewed(");
  assert.ok(iRegister > 0, "llama a registerView");
  assert.ok(iMark > iRegister, "marca la vista después de registrarla");
  assert.ok(detail.includes("console.warn"), "los errores se ignoran con console.warn");
});

test("RF-32: el temporizador de la vista se cancela al salir del detalle", () => {
  assert.ok(APP.includes("clearTimeout("), "hay clearTimeout");
  const renderStart = APP.indexOf("async function render()");
  const clearAt = APP.indexOf("clearTimeout(", renderStart);
  assert.ok(clearAt > renderStart && clearAt < renderStart + 500, "render() cancela el temporizador pendiente al navegar");
});

test("RF-32: la portada carga «Más vistos» en segundo plano solo sin búsqueda ni filtros y con showTopViewed", () => {
  assert.ok(APP.includes("store.listTopStats(6)"), "listTopStats(6)");
  assert.ok(APP.includes("store.getProductLite("), "productos con getProductLite");
  assert.ok(APP.includes("Promise.all("), "en paralelo");
  assert.ok(APP.includes("pickTop("), "calcula pickTop");
  assert.ok(APP.includes("topViewedHTML("), "pinta topViewedHTML");
  assert.ok(APP.includes("showTopViewed"), "solo si showTopViewed es true");
  assert.ok(APP.includes("activeFilterCount("), "sin filtros activos");
  assert.ok(APP.includes("showViewCounts"), "las cifras según showViewCounts");
  const load = APP.slice(APP.indexOf("function loadTopViewed"), APP.indexOf("async function fetchFirstPage"));
  assert.ok(load.includes("catch"), "si falla no muestra nada ni bloquea");
  assert.ok(APP.includes("topViewedCache"), "cachea el resultado durante la sesión");
});

test("RF-32: styles.css pinta «Más vistos» en 3 columnas y con scroll-snap en móvil", () => {
  const rule = CSS.slice(CSS.indexOf(".top-viewed-grid"), CSS.indexOf(".top-viewed-grid") + 260);
  assert.match(rule, /repeat\(3/, "3 tarjetas en fila en escritorio");
  assert.match(CSS, /\.top-rank\{[^}]*var\(--gold/, "insignia de puesto dorada con variables del tema");
  assert.match(CSS, /\.top-viewed-views\{[^}]*var\(--mute\)/, "etiqueta de vistas con variables del tema");
  assert.match(mobileCss, /\.top-viewed-grid\{[^}]*overflow-x:auto/, "desplazamiento horizontal en móvil");
  assert.match(mobileCss, /\.top-viewed-grid\{[^}]*scroll-snap-type/, "scroll-snap en móvil");
});

/* RF-38: portada compacta y búsqueda única en el navbar. */
test("RF-38: index.html tiene exactamente un #searchPanel con #searchSlot dentro", () => {
  assert.equal((INDEX.match(/id="searchPanel"/g) || []).length, 1, "exactamente un #searchPanel");
  assert.equal((INDEX.match(/id="searchSlot"/g) || []).length, 1, "exactamente un #searchSlot");
  const panel = INDEX.indexOf('id="searchPanel"');
  const slot = INDEX.indexOf('id="searchSlot"');
  assert.ok(panel >= 0 && slot > panel, "#searchSlot dentro de #searchPanel");
  assert.ok(!INDEX.includes('id="search"'), "sin la segunda barra estática del encabezado");
  assert.ok(!INDEX.includes('id="filtersBar"'), "la barra se monta desde JS, no duplicada en el HTML");
});

test("RF-38: el navbar va en orden marca, Catálogos, Admin, búsqueda y configuración", () => {
  const iBrand = INDEX.indexOf('id="brandName"');
  const iCatalogos = INDEX.indexOf('href="#/catalogos"');
  const iAdmin = INDEX.indexOf('id="adminLink"');
  const iPanel = INDEX.indexOf('id="searchPanel"');
  const iSettings = INDEX.indexOf('id="settingsBtn"');
  assert.ok(iBrand >= 0 && iCatalogos > iBrand, "Catálogos después de la marca");
  assert.ok(iAdmin > iCatalogos, "Admin/Panel después de Catálogos");
  assert.ok(iPanel > iAdmin, "#searchPanel después de Admin/Panel");
  assert.ok(iSettings > iPanel, "configuración después de la búsqueda");
  assert.ok(INDEX.includes('id="searchToggle"'), "botón de búsqueda móvil conservado");
  assert.ok(INDEX.includes('id="menuBtn"'), "botón de menú móvil conservado");
});

test("RF-38: app.js monta la barra una sola vez en #searchSlot y la ruta catalogs usa catalogsPageHTML", () => {
  assert.match(APP, /import\s*\{[^}]*\bcatalogsPageHTML\b[^}]*\}\s*from\s*"\.\/views\.js"/, "catalogsPageHTML desde views.js");
  assert.match(APP, /import\s*\{[^}]*\bsearchBarHTML\b[^}]*\}\s*from\s*"\.\/views\.js"/, "searchBarHTML desde views.js");
  assert.ok(APP.includes('getElementById("searchSlot")'), "monta en #searchSlot");
  assert.ok(APP.includes("catalogsPageHTML("), "la ruta catalogs pinta catalogsPageHTML");
  assert.ok(APP.includes('"catalogs"'), "ruta catalogs reconocida");
  assert.ok(APP.includes("countByCatalog") || APP.includes("loadCounts("), "conteos en segundo plano como hoy");
  assert.ok(APP.includes("document.activeElement"), "al actualizar no repinta el campo enfocado al escribir");
});

test("RF-41: styles.css ya no trae la bienvenida y conserva la barra plegable móvil bajo el navbar (RF-38)", () => {
  assert.ok(!CSS.includes(".ef-hero"), "sin reglas .ef-hero (RF-41)");
  assert.ok(!CSS.includes("hero-title"), "sin título de bienvenida (RF-41)");
  assert.match(mobileCss, /search-collapsed/, "barra plegable en móvil");
  assert.match(mobileCss, /\.catalog-nav\{[^}]*overflow-x:\s*auto/, "fichas con desplazamiento horizontal en móvil");
});

/* RF-41: rediseño visual rosa y blanco. */
test("RF-41: el título vuelve al sitio al salir del detalle (portada, catálogos y panel)", () => {
  assert.match(APP, /r\.name !== "detail"[\s\S]{0,200}document\.title\s*=\s*`\$[\s\S]{0,80}siteName\} · Catálogo`/, "render restaura el título por defecto fuera del detalle");
  assert.ok(APP.includes("document.title = `${p.name} · ${currentSite.siteName}`"), "el detalle sigue poniendo el producto");
});

test("RF-41: styles.css y bootstrap-theme.css definen la escala de espaciado y la paleta rosa y blanco", () => {
  const THEME = fs.readFileSync(path.join(ROOT, "public", "css", "bootstrap-theme.css"), "utf8");
  for (const [name, value] of [["--space-1", "4px"], ["--space-2", "8px"], ["--space-3", "12px"], ["--space-4", "16px"], ["--space-5", "24px"], ["--space-6", "32px"]]) {
    assert.ok(CSS.includes(`${name}:${value}`), `${name} es ${value}`);
  }
  for (const decl of [
    "--bg:#fff7f9", "--card:#ffffff", "--soft:#fde8ee", "--line:#f6d3de", "--control-line:#b9788d",
    "--ink:#3a1f29", "--mute:#7a5663", "--blue:#b52f62", "--on-blue:#ffffff", "--ok:#2f6b3f", "--bad:#b3261e",
  ]) assert.ok(CSS.includes(decl), `claro trae ${decl}`);
  for (const decl of [
    "--bg:#171014", "--card:#231a1f", "--soft:#30222a", "--line:#47333d", "--control-line:#8a6675",
    "--ink:#fbeef2", "--mute:#cdb2bc", "--blue:#ff8fb3", "--on-blue:#2b0f1a", "--ok:#9fd6a0", "--on-ok:#10240f", "--bad:#ff9a90", "--on-bad:#2b0f0c",
  ]) assert.ok(CSS.includes(decl), `oscuro trae ${decl}`);
  assert.ok(CSS.includes(".site-footer"), "pie en styles.css");
  assert.match(THEME, /\.btn\{[^}]*gap:\s*var\(--space-2/, "botones del puente con gap de 8px");
  assert.match(THEME, /\.form-control\{[^}]*height:\s*48px/, "input a 48px en el puente");
  assert.match(THEME, /\.custom-select\{[^}]*height:\s*48px/, "select a 48px en el puente");
  assert.ok(!/#2f6bff|#007bff|#0b1730|#10162a|#c4405c|#4a2530|#f28aa0/i.test(`${CSS}\n${THEME}`), "sin azules viejos escritos a mano");
});

test("RF-41: el menú de portada elimina el hero y el html usa la paleta nueva", () => {
  assert.ok(!APP.includes("heroText"), "app.js ya no pasa textos del hero");
  assert.ok(INDEX.includes('content="#fff7f9"'), "theme-color rosa claro");
});
