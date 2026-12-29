import { auth, authM } from "./firebase.js";
import * as store from "./store.js";
import { parseRoute, ADMIN_TABS } from "./router.js";
import { summaryHTML, socialsHTML, catalogSummaryHTML, salesReportHTML, reservationsHTML, newReservationsBadgeHTML } from "./views.js";
import { validateSalePrice, validateSaleCost, summarizeSales, rangeFor, salesToCsv } from "./sales.js";
import { summarize, summarizeByCatalog, investmentShares } from "./stats.js";
import { escapeHtml as h, formatPrice, availabilityLabel } from "./format.js";
import { APP } from "./config.js";
import { validateProduct, validatePhotos, parsePrice, margin, MAX_PHOTOS, MAX_PHOTO_BYTES, MAX_ORIGINAL_BYTES } from "./validation.js";
import { compressImage, resizeDataUrl } from "./images.js";
import { describeError } from "./errors.js";
import { buildProduct } from "./product.js";
import { normalizeWhatsapp, resolveWhatsapp } from "./contact.js";
import { DEFAULT_CATALOG_ID, catalogOf, slugify, uniqueSlug, normalizeIcon, validateCatalog, EMOJI_CHOICES } from "./catalogs.js";
import { iconHTML } from "./icons.js";
import { availabilityFor, normalizeStock, resolveStock, fulfillmentOf } from "./stock.js";
import { showAlert, confirmAction, promptFields } from "./alerts.js";
import { describeProductErrors, firstInvalidFieldId } from "./alert-model.js";
import { missingCatalog } from "./paging.js";
import { TOP_ADMIN_COUNT, pickTop } from "./popularity.js";
import {
  DEFAULT_SITE,
  PALETTE_FLAMINGO,
  normalizeSite,
  normalizeHex,
  addSocial,
  detectNetwork,
  readableTextColor,
  loadSiteCache,
  saveSiteCache,
} from "./site-settings.js";

/* RF-16: estado interno del panel admin. */
let currentCtx = null;
let photos = [], editId = null, editingCatalogId = null, editSold = 0;
let processingPhotos = false, photoJob = 0;
let inventoryCatalog = "", inventoryQuery = "", inventoryLimit = 15;
/* RF-26: filtros y datos del corte de caja de la pestaña Ventas. */
let salesPeriod = "today", salesCatalog = "", salesFrom = "", salesTo = "";
let salesItems = [], salesTruncated = false, lastSalesRange = null;
let siteSocials = [];
/* RF-31: datos de la pestaña Apartados y conteo de nuevos por producto. */
let reservationsItems = [], reservationsFilter = "nuevo", reservationsNewCounts = {}, reservationsSiteName = "";
let adminMoreOutsideBound = false;

const SITE_COLORS = [
  { siteKey: "mainColor", label: "Principal", colorId: "siteMainColor", hexId: "siteMainHex", eyeId: "siteMainEye", errId: "siteMainHexErr" },
  { siteKey: "headerColor", label: "Encabezado", colorId: "siteHeaderColor", hexId: "siteHeaderHex", eyeId: "siteHeaderEye", errId: "siteHeaderHexErr" },
  { siteKey: "footerColor", label: "Pie", colorId: "siteFooterColor", hexId: "siteFooterHex", eyeId: "siteFooterEye", errId: "siteFooterHexErr" },
];

function siteStorage() {
  try { return window.localStorage; } catch { return null; }
}
const INVENTORY_PAGE = 15;

const TAB_LABELS = { resumen: "Resumen", crear: "Crear", inventario: "Inventario", apartados: "Apartados", ventas: "Ventas", catalogos: "Catálogos", sitio: "Sitio" };
const TAB_ICONS = {
  resumen: "fi-rr-dashboard", // verificar en flaticon.com/uicons
  crear: "fi-rr-plus", // verificar en flaticon.com/uicons
  inventario: "fi-rr-box", // verificar en flaticon.com/uicons
  apartados: "fi-rr-bookmark", // verificar en flaticon.com/uicons
  ventas: "fi-rr-receipt", // verificar en flaticon.com/uicons
  catalogos: "fi-rr-apps", // verificar en flaticon.com/uicons
  sitio: "fi-rr-settings", // verificar en flaticon.com/uicons
};
/* RF-31: en móvil la barra muestra estas cuatro y el resto va en «Más». */
const MOBILE_PRIMARY_TABS = ["resumen", "crear", "inventario", "apartados"];
const MOBILE_MORE_TABS = ["catalogos", "ventas", "sitio"];

function loginHTML() {
  return `<form class="box login-box card" id="login"><div class="card-header"><h2>Entrar al panel</h2></div>
    <div class="form-group"><label for="em">Correo</label><input class="form-control" id="em" type="email" required autocomplete="username"></div>
    <div class="form-group"><label for="pw">Contraseña</label><input class="form-control" id="pw" type="password" required autocomplete="current-password"></div>
    <p class="err" id="lerr"></p><button class="btn btn-primary">Entrar</button></form>`;
}

function panel(tab, activeTab, content) {
  return `<section class="admin-panel" id="panel-${tab}" role="tabpanel" aria-labelledby="tab-${tab}"${tab === activeTab ? "" : " hidden"}>${content}</section>`;
}

function tabButtonHTML(tab, activeTab, newCount = 0) {
  const selected = tab === activeTab;
  const badge = tab === "apartados" ? newReservationsBadgeHTML(newCount) : "";
  return `<button type="button" class="admin-tab nav-link${selected ? " active" : ""}" role="tab" id="tab-${tab}" data-admin-tab="${tab}" aria-selected="${selected}" aria-controls="panel-${tab}" tabindex="${selected ? "0" : "-1"}">${iconHTML(TAB_ICONS[tab])}<span>${h(TAB_LABELS[tab])}</span>${badge}</button>`;
}

function tabsHTML(activeTab, newCount = 0) {
  const primary = MOBILE_PRIMARY_TABS.filter((t) => ADMIN_TABS.includes(t)).map((t) => tabButtonHTML(t, activeTab, newCount)).join("");
  const secondary = MOBILE_MORE_TABS.filter((t) => ADMIN_TABS.includes(t)).map((t) => tabButtonHTML(t, activeTab, newCount)).join("");
  const moreActive = MOBILE_MORE_TABS.includes(activeTab);
  return `<div class="admin-tabs nav nav-pills" role="tablist" aria-label="Secciones del panel">${primary}<div class="admin-more"><button type="button" class="admin-tab admin-more-btn nav-link${moreActive ? " active" : ""}" id="adminMoreBtn" aria-expanded="false" aria-haspopup="true" aria-controls="adminMoreSheet">${iconHTML("fi-rr-menu-burger")}<span>Más</span></button><div class="admin-more-sheet" id="adminMoreSheet" hidden>${secondary}</div></div></div>`;
}

function setAdminMoreOpen(open) {
  const sheet = document.getElementById("adminMoreSheet");
  const btn = document.getElementById("adminMoreBtn");
  if (sheet) sheet.hidden = !open;
  if (btn) btn.setAttribute("aria-expanded", String(open));
}

function activateTab(tab, { updateHash = true } = {}) {
  if (!ADMIN_TABS.includes(tab)) tab = "resumen";
  const app = currentCtx.app;
  app.querySelectorAll('[role="tab"]').forEach((btn) => {
    const selected = btn.dataset.adminTab === tab;
    btn.setAttribute("aria-selected", String(selected));
    btn.tabIndex = selected ? 0 : -1;
    btn.classList.toggle("active", selected);
  });
  app.querySelectorAll('[role="tabpanel"]').forEach((el) => {
    el.hidden = el.id !== `panel-${tab}`;
  });
  // RF-31: si la pestaña activa vive en «Más», el botón Más queda resaltado.
  app.querySelector("#adminMoreBtn")?.classList.toggle("active", MOBILE_MORE_TABS.includes(tab));
  if (updateHash) {
    // RF-16: actualiza el hash sin disparar hashchange ni recargar los datos.
    const hash = tab === "resumen" ? "#/admin" : `#/admin/${tab}`;
    if (location.hash !== hash) history.replaceState(null, "", hash);
  }
}

/* RF-11: guardar número de WhatsApp del admin en site/contact */
async function onSaveContact() {
  const input = document.getElementById("waNumber");
  const err = document.getElementById("waErr");
  const n = normalizeWhatsapp(input.value);
  if (!n) {
    err.textContent = "Número inválido: usa código de país + número (11 a 15 dígitos), sin '+' ni espacios. Ej. 52XXXXXXXXXX.";
    return;
  }
  err.textContent = "";
  try {
    await store.saveContact(n);
    input.value = n;
    currentCtx.toast("Número guardado");
  } catch (e) {
    err.textContent = describeError(e);
  }
}

const f = () => document.getElementById("pf");
const fv = (id) => document.getElementById(id).value;

/* RF-18: ajustes del sitio en la pestaña Sitio del panel. */
function siteColorValue(info, fallback) {
  const hexInput = document.getElementById(info.hexId);
  const valid = normalizeHex(hexInput?.value);
  if (valid) return valid;
  const picker = document.getElementById(info.colorId);
  return normalizeHex(picker?.value) || fallback;
}

function updateSitePreview() {
  const preview = document.getElementById("sitePreview");
  if (!preview) return;
  const name = (document.getElementById("siteName")?.value ?? "").trim() || DEFAULT_SITE.siteName;
  const footerText = document.getElementById("siteFooterText")?.value ?? "";
  const main = siteColorValue(SITE_COLORS[0], DEFAULT_SITE.mainColor);
  const headerColor = siteColorValue(SITE_COLORS[1], DEFAULT_SITE.headerColor);
  const footerColor = siteColorValue(SITE_COLORS[2], DEFAULT_SITE.footerColor);

  const header = document.getElementById("sitePreviewHeader");
  if (header) {
    header.style.background = headerColor;
    header.style.color = readableTextColor(headerColor);
  }
  const brand = document.getElementById("sitePreviewBrand");
  if (brand) brand.textContent = name;
  const btn = document.getElementById("sitePreviewBtn");
  if (btn) {
    btn.style.background = main;
    btn.style.color = readableTextColor(main);
  }
  const footer = document.getElementById("sitePreviewFooter");
  if (footer) {
    footer.style.background = footerColor;
    footer.style.color = readableTextColor(footerColor);
  }
  const footerP = document.getElementById("sitePreviewFooterText");
  if (footerP) footerP.textContent = footerText;
  const previewSocials = document.getElementById("sitePreviewSocials");
  if (previewSocials) previewSocials.innerHTML = socialsHTML(siteSocials);
}

function renderSiteSocials() {
  const list = document.getElementById("socialList");
  if (!list) return;
  list.innerHTML = siteSocials.length
    ? siteSocials.map((url, i) => {
      const net = detectNetwork(url);
      return `<div class="social-row list-group-item">
        <span class="social-row-icon">${iconHTML(net.icon)}</span>
        <span class="social-row-text"><strong>${h(net.label)}</strong><small>${h(url)}</small></span>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-remove-social="${i}" aria-label="Quitar ${h(net.label)}">Quitar</button>
      </div>`;
    }).join("")
    : '<p class="hint">Aún no hay redes sociales.</p>';
  updateSitePreview();
}

function setSiteColor(info, hex) {
  const normalized = normalizeHex(hex);
  if (!normalized) return;
  const colorInput = document.getElementById(info.colorId);
  const hexInput = document.getElementById(info.hexId);
  const err = document.getElementById(info.errId);
  if (colorInput) colorInput.value = normalized;
  if (hexInput) hexInput.value = normalized;
  if (err) err.textContent = "";
}

function fillSiteForm(raw) {
  const site = normalizeSite(raw);
  const name = document.getElementById("siteName");
  const footerText = document.getElementById("siteFooterText");
  if (name) name.value = site.siteName;
  if (footerText) footerText.value = site.footerText;
  if (document.getElementById("siteShowTopViewed")) document.getElementById("siteShowTopViewed").checked = site.showTopViewed;
  if (document.getElementById("siteShowViewCounts")) document.getElementById("siteShowViewCounts").checked = site.showViewCounts;
  for (const info of SITE_COLORS) {
    setSiteColor(info, site[info.siteKey]);
    const err = document.getElementById(info.errId);
    if (err) err.textContent = "";
  }
  siteSocials = [...site.socials];
  const urlInput = document.getElementById("socialUrl");
  if (urlInput) urlInput.value = "";
  const socialErr = document.getElementById("socialErr");
  if (socialErr) socialErr.textContent = "";
  const siteErr = document.getElementById("siteErr");
  if (siteErr) siteErr.textContent = "";
  renderSiteSocials();
}

async function onSaveSiteSettings() {
  const siteErr = document.getElementById("siteErr");
  if (siteErr) siteErr.textContent = "";
  const colors = {};
  let invalidColor = false;
  for (const info of SITE_COLORS) {
    const hexInput = document.getElementById(info.hexId);
    const colorInput = document.getElementById(info.colorId);
    const fieldErr = document.getElementById(info.errId);
    const hex = normalizeHex(hexInput?.value);
    if (!hex) {
      if (fieldErr) fieldErr.textContent = "Color inválido. Usa #rrggbb o #rgb.";
      invalidColor = true;
    } else {
      if (fieldErr) fieldErr.textContent = "";
      if (hexInput) hexInput.value = hex;
      if (colorInput) colorInput.value = hex;
      colors[info.siteKey] = hex;
    }
  }
  if (invalidColor) {
    if (siteErr) siteErr.textContent = "Revisa los colores: usa hexadecimal válido (#rrggbb o #rgb).";
    return;
  }
  const site = normalizeSite({
    siteName: document.getElementById("siteName")?.value ?? "",
    footerText: document.getElementById("siteFooterText")?.value ?? "",
    mainColor: colors.mainColor,
    headerColor: colors.headerColor,
    footerColor: colors.footerColor,
    socials: [...siteSocials],
    showTopViewed: document.getElementById("siteShowTopViewed")?.checked,
    showViewCounts: document.getElementById("siteShowViewCounts")?.checked,
  });
  const btn = document.getElementById("siteSave");
  if (btn) btn.disabled = true;
  try {
    await store.saveSiteSettings(site);
    if (typeof currentCtx.applySite === "function") currentCtx.applySite(site);
    saveSiteCache(siteStorage(), site);
    fillSiteForm(site);
    currentCtx.toast("Sitio actualizado");
  } catch (e) {
    if (siteErr) siteErr.textContent = describeError(e);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindSiteSettings() {
  for (const info of SITE_COLORS) {
    const colorInput = document.getElementById(info.colorId);
    const hexInput = document.getElementById(info.hexId);
    const err = document.getElementById(info.errId);
    const eyeBtn = document.getElementById(info.eyeId);
    if (!colorInput || !hexInput) continue;

    colorInput.addEventListener("input", () => {
      const hex = normalizeHex(colorInput.value);
      if (!hex) return;
      colorInput.value = hex;
      hexInput.value = hex;
      if (err) err.textContent = "";
      updateSitePreview();
    });

    hexInput.addEventListener("input", () => {
      const hex = normalizeHex(hexInput.value);
      if (hex) {
        colorInput.value = hex;
        if (err) err.textContent = "";
      } else if (err) {
        err.textContent = "Color inválido. Usa #rrggbb o #rgb.";
      }
      updateSitePreview();
    });

    hexInput.addEventListener("blur", () => {
      const hex = normalizeHex(hexInput.value);
      if (hex) {
        hexInput.value = hex;
        colorInput.value = hex;
        if (err) err.textContent = "";
      } else {
        hexInput.value = colorInput.value;
        if (err) err.textContent = "";
      }
      updateSitePreview();
    });

    if (eyeBtn && !eyeBtn.hidden && typeof window !== "undefined" && typeof window.EyeDropper === "function") {
      eyeBtn.addEventListener("click", async () => {
        try {
          const result = await new window.EyeDropper().open();
          setSiteColor(info, result?.sRGBHex);
          updateSitePreview();
        } catch {
          // El usuario canceló el cuentagotas.
        }
      });
    }
  }

  document.getElementById("siteName")?.addEventListener("input", updateSitePreview);
  document.getElementById("siteFooterText")?.addEventListener("input", updateSitePreview);

  document.getElementById("socialAdd")?.addEventListener("click", () => {
    const input = document.getElementById("socialUrl");
    const err = document.getElementById("socialErr");
    const res = addSocial(siteSocials, input?.value ?? "");
    if (!res.ok) {
      const msg = res.error === "max"
        ? "Máximo 8 redes sociales."
        : res.error === "duplicate"
          ? "Esa red social ya está agregada."
          : "Enlace inválido. Usa una URL http o https.";
      if (err) err.textContent = msg;
      return;
    }
    siteSocials = res.socials;
    if (input) input.value = "";
    if (err) err.textContent = "";
    renderSiteSocials();
  });

  document.getElementById("socialUrl")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      document.getElementById("socialAdd")?.click();
    }
  });

  document.getElementById("socialList")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove-social]");
    if (!btn) return;
    const idx = Number(btn.dataset.removeSocial);
    if (!Number.isInteger(idx) || idx < 0 || idx >= siteSocials.length) return;
    siteSocials.splice(idx, 1);
    const err = document.getElementById("socialErr");
    if (err) err.textContent = "";
    renderSiteSocials();
  });

  document.getElementById("siteLogoColors")?.addEventListener("click", () => {
    for (const info of SITE_COLORS) setSiteColor(info, PALETTE_FLAMINGO[info.siteKey]);
    updateSitePreview();
    currentCtx?.toast("Colores del logo cargados. Pulsa Guardar para aplicarlos");
  });
  document.getElementById("siteReset")?.addEventListener("click", () => fillSiteForm(DEFAULT_SITE));
  document.getElementById("siteSave")?.addEventListener("click", onSaveSiteSettings);
}

/* RF-13: formulario de catálogo (crear nuevo o editar uno existente). */
function resetCatalogForm() {
  editingCatalogId = null;
  const title = document.getElementById("catalogFormTitle");
  const save = document.getElementById("catSave");
  if (!title || !save) return;
  document.getElementById("catName").value = "";
  document.getElementById("catIcon").value = "fi-rr-box";
  title.textContent = "Nuevo catálogo";
  save.textContent = "Crear catálogo";
  document.querySelectorAll("[data-ce]").forEach((el) => (el.textContent = ""));
  document.getElementById("catErr").textContent = "";
}

function editCatalog(id, catalogs) {
  const c = catalogs.find((x) => x.id === id);
  if (!c) return;
  editingCatalogId = id;
  document.getElementById("catalogFormTitle").textContent = "Editar catálogo";
  document.getElementById("catSave").textContent = "Guardar catálogo";
  document.getElementById("catName").value = c.name;
  document.getElementById("catIcon").value = normalizeIcon(c.icon);
  document.getElementById("catErr").textContent = "";
  document.getElementById("catalogCard").scrollIntoView({ behavior: "smooth" });
}

async function onSaveCatalog(catalogs) {
  const name = document.getElementById("catName").value;
  const iconInput = document.getElementById("catIcon").value;
  const { valid, errors } = validateCatalog({ name, icon: iconInput });
  document.querySelectorAll("[data-ce]").forEach((el) => (el.textContent = errors[el.dataset.ce] ?? ""));
  if (!valid) return;

  const cleanName = name.trim();
  const icon = normalizeIcon(iconInput.trim());
  const editing = editingCatalogId;
  const existing = catalogs.map((c) => c.id);
  const base = slugify(cleanName) || "catalogo";
  const id = editing || uniqueSlug(base, existing);
  const current = catalogs.find((c) => c.id === id);
  const order = current?.order ?? Math.max(0, ...catalogs.map((c) => c.order || 0)) + 1;
  const err = document.getElementById("catErr");
  err.textContent = "";

  try {
    await store.saveCatalog({ id, name: cleanName, icon, order });
    currentCtx.resetCatalogsCache();
    currentCtx.toast(editing ? "Catálogo actualizado" : "Catálogo creado");
    await showAdmin(currentCtx);
  } catch (e) {
    err.textContent = describeError(e);
  }
}

function startNewProduct(catalogId) {
  resetForm();
  document.getElementById("catalogId").value = catalogId;
  f().scrollIntoView({ behavior: "smooth" });
}

/* RF-22: estado de procesamiento de fotos y mensaje en el campo de fotografías. */
function setPhotosProcessing(busy) {
  processingPhotos = busy;
  const saveBtn = document.getElementById("save");
  if (saveBtn) saveBtn.disabled = busy;
  const errEl = document.querySelector('[data-e="photos"]');
  if (busy && errEl) errEl.textContent = "Procesando fotos…";
}

function drawSlots() {
  document.getElementById("slots").innerHTML = photos.map((s, i) => `<div class="slot">
      <div class="slot-media"><img src="${h(s)}" alt=""><button type="button" class="slot-remove" data-rm="${i}" aria-label="Quitar foto">×</button></div>
      <button type="button" class="btn btn-outline-secondary btn-sm slot-cover" data-cover="${i}"${i === 0 ? " disabled" : ""}>Hacer portada</button>
    </div>`).join("");
  document.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => {
    photos.splice(+b.dataset.rm, 1);
    drawSlots();
  }));
  document.querySelectorAll("[data-cover]").forEach((b) => b.addEventListener("click", () => {
    const index = +b.dataset.cover;
    if (!Number.isInteger(index) || index <= 0 || index >= photos.length) return;
    const [cover] = photos.splice(index, 1);
    photos.unshift(cover);
    drawSlots();
  }));
}
function resetForm() {
  editId = null;
  editSold = 0;
  photos = [];
  photoJob++;
  setPhotosProcessing(false);
  HTMLFormElement.prototype.reset.call(f());
  const saveBtn = document.getElementById("save");
  if (saveBtn) saveBtn.textContent = "Guardar producto";
  const photoErr = document.querySelector('[data-e="photos"]');
  if (photoErr) photoErr.textContent = "";
  document.getElementById("ft").textContent = "Nuevo producto";
  const catalogSelect = document.getElementById("catalogId");
  if (catalogSelect) catalogSelect.value = DEFAULT_CATALOG_ID;
  drawSlots();
  updMargin();
  updPreorderFields();
}
function updMargin() {
  const m = margin(parsePrice(fv("price")), parsePrice(fv("cost")));
  document.getElementById("mg").textContent = m === null ? "" : `Margen: ${m}%`;
}

/* RF-27: al activar «bajo pedido» se ocultan precio, costo y existencias. */
function updPreorderFields() {
  const on = document.getElementById("preorder")?.checked === true;
  if (document.getElementById("priceCostFields")) document.getElementById("priceCostFields").hidden = on;
  if (document.getElementById("stockField")) document.getElementById("stockField").hidden = on;
  const mg = document.getElementById("mg");
  if (mg) mg.hidden = on;
  updStockPreview();
}

/* RF-17: el estado público se deriva de las existencias; el admin no lo elige. */
function updStockPreview() {
  const el = document.getElementById("stockPreview");
  if (!el) return;
  const preorder = document.getElementById("preorder")?.checked === true;
  const stock = normalizeStock(fv("stock")) ?? 0;
  el.textContent = `Se publicará como: ${preorder ? "Bajo pedido" : availabilityLabel(availabilityFor(stock, editSold))}`;
}

/* ---------- Inventario (RF-16): filtro y paginación en memoria ---------- */
const normalizeSearch = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function filteredInventory(list) {
  const q = normalizeSearch(inventoryQuery.trim());
  return list.filter((p) => {
    if (inventoryCatalog && catalogOf(p) !== inventoryCatalog) return false;
    if (q && !normalizeSearch(p.name).includes(q)) return false;
    return true;
  });
}

/* RF-21: cierra los menús de fila abiertos (al elegir una acción o tocar fuera). */
function closeRowMenus(except = null) {
  document.querySelectorAll("details.row-menu[open]").forEach((menu) => {
    if (menu !== except) menu.removeAttribute("open");
  });
}

let rowMenuOutsideBound = false;
function bindRowMenuOutside() {
  if (rowMenuOutsideBound) return;
  rowMenuOutsideBound = true;
  document.addEventListener("click", (e) => {
    document.querySelectorAll("details.row-menu[open]").forEach((menu) => {
      if (menu.contains(e.target) && !e.target.closest(".row-menu-list a, .row-menu-list button")) return;
      menu.removeAttribute("open");
    });
  });
}

function productRowHTML(p, catalogs, priv, newCounts = {}) {
  const catalogId = catalogOf(p);
  const catalogName = catalogs.find((c) => c.id === catalogId)?.name ?? catalogId;
  const { stock, sold } = resolveStock(p, priv?.[p.id]);
  // RF-27: bajo pedido sin precio ni existencias; la venta siempre está habilitada.
  const preorder = fulfillmentOf(p) === "preorder";
  const viewBtn = `<a class="btn btn-outline-secondary btn-sm" href="#/producto/${encodeURIComponent(p.id)}">Ver</a>`;
  const editBtn = `<button type="button" class="btn btn-outline-secondary btn-sm" data-edit="${h(p.id)}">${iconHTML("fi-rr-edit")}Editar</button>`;
  const sellBtn = `<button type="button" class="btn btn-outline-secondary btn-sm" data-sell="${h(p.id)}"${!preorder && stock === 0 ? " disabled" : ""}>${iconHTML("fi-rr-shopping-cart")}Registrar venta</button>`;
  const delBtn = `<button type="button" class="btn btn-danger btn-sm" data-del="${h(p.id)}">${iconHTML("fi-rr-trash")}Borrar</button>`;
  // RF-31: etiqueta de apartados nuevos del producto.
  const newCount = Number.isFinite(newCounts?.[p.id]) && newCounts[p.id] > 0 ? Math.floor(newCounts[p.id]) : 0;
  const reserveTag = newCount > 0 ? ` <span class="badge badge-warning badge-pill reservations-tag">${h(`${newCount} apartado(s)`)}</span>` : "";
  const detail = preorder
    ? `Precio: — · ${h(catalogName)} · Bajo pedido · Vendidas: ${h(String(sold))}${reserveTag}`
    : `${formatPrice(p.price, APP)} · ${h(catalogName)} · Existencias: ${h(String(stock))} · Vendidas: ${h(String(sold))}${reserveTag}`;
  return `<div class="arow list-group-item"><img src="${h(p.thumb)}" alt=""><div class="n"><strong>${h(p.name)}</strong><br><small>${detail}</small></div>
      <div class="arow-desktop">${viewBtn}${editBtn}${sellBtn}${delBtn}</div>
      <div class="arow-mobile">${sellBtn}<details class="row-menu"><summary class="btn btn-outline-secondary btn-sm row-menu-toggle" aria-label="Más acciones">⋯</summary><div class="row-menu-list dropdown-menu">${viewBtn}${editBtn}${delBtn}</div></details></div></div>`;
}

function renderInventory(list, catalogs, priv, newCounts = {}) {
  const container = document.getElementById("invList");
  const more = document.getElementById("invMore");
  if (!container || !more) return;
  const filtered = filteredInventory(list);
  const shown = filtered.slice(0, inventoryLimit);
  container.innerHTML = shown.map((p) => productRowHTML(p, catalogs, priv, newCounts)).join("")
    || `<p class="msg">${list.length ? "Ningún producto coincide con los filtros." : "Todavía no hay productos. Crea el primero en la pestaña Crear."}</p>`;
  more.hidden = filtered.length <= inventoryLimit;
}

function bindTabs() {
  const tablist = currentCtx.app.querySelector('[role="tablist"]');
  if (!tablist) return;
  tablist.addEventListener("click", (e) => {
    const moreBtn = e.target.closest("#adminMoreBtn");
    if (moreBtn) {
      setAdminMoreOpen(moreBtn.getAttribute("aria-expanded") !== "true");
      return;
    }
    const btn = e.target.closest('[role="tab"]');
    if (btn) {
      activateTab(btn.dataset.adminTab);
      if (document.getElementById("adminMoreSheet")?.contains(btn)) setAdminMoreOpen(false);
    }
  });
  if (!adminMoreOutsideBound) {
    adminMoreOutsideBound = true;
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".admin-more")) setAdminMoreOpen(false);
    });
  }
  tablist.addEventListener("keydown", (e) => {
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    const idx = tabs.indexOf(document.activeElement);
    if (idx < 0) return;
    let next = null;
    if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next === null) return;
    e.preventDefault();
    if (document.getElementById("adminMoreSheet")?.contains(tabs[next])) setAdminMoreOpen(true);
    tabs[next].focus();
    activateTab(tabs[next].dataset.adminTab);
  });
}

function bindInventory(list, catalogs, priv) {
  const catalogSelect = document.getElementById("invCatalog");
  const queryInput = document.getElementById("invQ");
  const more = document.getElementById("invMore");
  const container = document.getElementById("invList");
  if (catalogSelect) {
    catalogSelect.value = inventoryCatalog;
    catalogSelect.addEventListener("change", () => {
      inventoryCatalog = catalogSelect.value;
      inventoryLimit = INVENTORY_PAGE;
      renderInventory(list, catalogs, priv, reservationsNewCounts);
    });
  }
  if (queryInput) {
    queryInput.addEventListener("input", () => {
      inventoryQuery = queryInput.value;
      inventoryLimit = INVENTORY_PAGE;
      renderInventory(list, catalogs, priv, reservationsNewCounts);
    });
  }
  more?.addEventListener("click", () => {
    inventoryLimit += INVENTORY_PAGE;
    renderInventory(list, catalogs, priv, reservationsNewCounts);
  });
  container?.addEventListener("click", async (e) => {
    if (e.target.closest("details.row-menu a, details.row-menu button")) closeRowMenus();
    const editBtn = e.target.closest("[data-edit]");
    if (editBtn) { await editProduct(editBtn.dataset.edit, priv); return; }
    const sellBtn = e.target.closest("[data-sell]");
    if (sellBtn) {
      const p = list.find((x) => x.id === sellBtn.dataset.sell);
      if (await registrarVenta(p, sellBtn)) await showAdmin(currentCtx);
      return;
    }
    const delBtn = e.target.closest("[data-del]");
    if (delBtn) {
      const p = list.find((x) => x.id === delBtn.dataset.del);
      if (!(await confirmAction({
        type: "danger",
        title: "Borrar producto",
        message: p ? `¿Borrar «${p.name}»? No se puede deshacer.` : "¿Borrar este producto? No se puede deshacer.",
        opener: delBtn,
      }))) return;
      await store.removeProduct(delBtn.dataset.del);
      currentCtx.toast("Producto borrado");
      await showAdmin(currentCtx);
    }
  });
  renderInventory(list, catalogs, priv, reservationsNewCounts);
}

/* RF-26/RF-27/RF-31: flujo compartido de «Registrar venta» (Inventario y
 * Apartados). Pide precio real (y costo real si es bajo pedido), valida y
 * vende con sellOne. Devuelve true solo si la venta se concretó. */
async function registrarVenta(p, opener) {
  if (!p) {
    currentCtx.toast("Este producto ya no existe.");
    return false;
  }
  // RF-27: bajo pedido pide precio de venta (vacío) y costo real obligatorio.
  const preorder = fulfillmentOf(p) === "preorder";
  // RF-26: capturar el precio real cobrado (por defecto el de lista) y la nota.
  let values = null;
  let check = null;
  let costCheck = null;
  let priceText = preorder ? "" : Number.isFinite(p.price) ? String(p.price) : "";
  let costText = "";
  let noteText = "";
  while (true) {
    values = await promptFields({
      type: "info",
      title: "Registrar venta",
      message: preorder ? `«${p.name}» · Bajo pedido` : `«${p.name}» · Precio de lista: ${formatPrice(p.price, APP)}`,
      confirmText: "Registrar venta",
      opener,
      fields: [
        { id: "salePrice", label: "Precio de venta", value: priceText, inputmode: "decimal", maxlength: 12, required: true },
        ...(preorder ? [{ id: "unitCost", label: "Costo real", value: costText, inputmode: "decimal", maxlength: 12, required: true }] : []),
        { id: "note", label: "Nota (opcional)", value: noteText, maxlength: 140 },
      ],
    });
    if (values === null) return false;
    check = validateSalePrice(values.salePrice);
    costCheck = preorder ? validateSaleCost(values.unitCost) : null;
    if (check.valid && (!preorder || costCheck.valid)) break;
    const invalid = !check.valid ? check : costCheck;
    await showAlert({
      type: "warning",
      title: preorder && check.valid ? "Revisa el costo" : "Revisa el precio",
      message: invalid.error,
      confirmText: "Volver a intentarlo",
      opener,
    });
    priceText = values.salePrice ?? "";
    costText = values.unitCost ?? "";
    noteText = values.note ?? "";
  }
  try {
    const ok = preorder ? await store.sellOne(p.id, { salePrice: check.value, note: values.note ?? "", unitCost: costCheck.value }) : await store.sellOne(p.id, { salePrice: check.value, note: values.note ?? "" });
    if (ok) {
      currentCtx.toast(`Venta registrada por ${formatPrice(check.value, APP)}`);
      return true;
    }
    currentCtx.toast("No se pudo registrar");
    return false;
  } catch (err) {
    currentCtx.toast(describeError(err));
    return false;
  }
}

/* ---------- Apartados (RF-31) ---------- */

function renderReservations() {
  const box = document.getElementById("reservationsList");
  if (!box) return;
  const filtered = reservationsFilter === "all"
    ? reservationsItems
    : reservationsItems.filter((r) => r.status === reservationsFilter);
  box.innerHTML = reservationsHTML(filtered, { siteName: reservationsSiteName });
}

async function refreshReservations(list, catalogs, priv) {
  const err = document.getElementById("resErr");
  try {
    reservationsItems = await store.listReservations();
    if (err) err.textContent = "";
  } catch (e) {
    reservationsItems = [];
    if (err) err.textContent = describeError(e);
  }
  reservationsNewCounts = {};
  for (const r of reservationsItems) {
    if (r.status === "nuevo" && r.productId) {
      reservationsNewCounts[r.productId] = (reservationsNewCounts[r.productId] ?? 0) + 1;
    }
  }
  renderReservations();
  renderInventory(list, catalogs, priv, reservationsNewCounts);
}

function bindReservations(list, catalogs, priv, currentSite) {
  reservationsSiteName = currentSite?.siteName ?? "";
  const filterSel = document.getElementById("resFilter");
  if (filterSel) {
    filterSel.value = reservationsFilter;
    filterSel.addEventListener("change", () => {
      reservationsFilter = filterSel.value || "nuevo";
      renderReservations();
    });
  }
  document.getElementById("resDeleteClosed")?.addEventListener("click", async (e) => {
    if (!(await confirmAction({
      type: "danger",
      title: "Borrar cerrados",
      message: "¿Borrar todos los apartados cerrados? No se puede deshacer.",
      confirmText: "Borrar",
      opener: e.currentTarget,
    }))) return;
    try {
      const n = await store.deleteClosedReservations();
      currentCtx.toast(`${n} apartado(s) cerrado(s) borrado(s)`);
      await refreshReservations(list, catalogs, priv);
    } catch (err) { currentCtx.toast(describeError(err)); }
  });
  document.getElementById("reservationsList")?.addEventListener("click", async (e) => {
    const contactBtn = e.target.closest("[data-reservation-contact]");
    const closeBtn = e.target.closest("[data-reservation-close]");
    const deleteBtn = e.target.closest("[data-reservation-delete]");
    const sellBtn = e.target.closest("[data-reservation-sell]");
    try {
      if (contactBtn) {
        await store.updateReservationStatus(contactBtn.dataset.reservationContact, "contactado");
        await refreshReservations(list, catalogs, priv);
        return;
      }
      if (closeBtn) {
        await store.updateReservationStatus(closeBtn.dataset.reservationClose, "cerrado");
        await refreshReservations(list, catalogs, priv);
        return;
      }
      if (deleteBtn) {
        const id = deleteBtn.dataset.reservationDelete;
        const r = reservationsItems.find((x) => String(x.id) === id);
        if (!(await confirmAction({
          type: "danger",
          title: "Borrar apartado",
          message: r ? `¿Borrar el apartado de «${r.productName}»? No se puede deshacer.` : "¿Borrar este apartado? No se puede deshacer.",
          confirmText: "Borrar",
          opener: deleteBtn,
        }))) return;
        await store.deleteReservation(id);
        currentCtx.toast("Apartado borrado");
        await refreshReservations(list, catalogs, priv);
        return;
      }
      if (sellBtn) {
        const r = reservationsItems.find((x) => String(x.id) === sellBtn.dataset.reservationSell);
        const p = list.find((x) => x.id === r?.productId);
        if (!r || !p) {
          currentCtx.toast("Este producto ya no existe.");
          return;
        }
        if (await registrarVenta(p, sellBtn)) {
          await store.updateReservationStatus(r.id, "cerrado");
          await showAdmin(currentCtx);
        }
      }
    } catch (err) { currentCtx.toast(describeError(err)); }
  });
  refreshReservations(list, catalogs, priv);
}

/* ---------- Ventas / corte de caja (RF-26) ---------- */
const SALES_PERIODS = [
  ["today", "Hoy"],
  ["yesterday", "Ayer"],
  ["last7", "Últimos 7 días"],
  ["month", "Este mes"],
  ["custom", "Fechas"],
];
const pad2 = (n) => String(n).padStart(2, "0");
const fmtDay = (d) => (d ? `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}` : "");

function salesPeriodLabel(range) {
  const label = SALES_PERIODS.find(([id]) => id === salesPeriod)?.[1] ?? salesPeriod;
  if (!range) return label;
  const last = new Date(range.end.getFullYear(), range.end.getMonth(), range.end.getDate() - 1);
  return range.start.getTime() === last.getTime() ? `${label} · ${fmtDay(range.start)}` : `${label} · ${fmtDay(range.start)} a ${fmtDay(last)}`;
}

function salesCsvName(range) {
  const ref = range ? new Date(range.end.getFullYear(), range.end.getMonth(), range.end.getDate() - 1) : new Date();
  return `corte-${ref.getFullYear()}-${pad2(ref.getMonth() + 1)}-${pad2(ref.getDate())}.csv`;
}

function filteredSales() {
  return salesCatalog ? salesItems.filter((s) => catalogOf(s) === salesCatalog) : [...salesItems];
}

function renderSalesReport(catalogs) {
  const box = document.getElementById("salesReport");
  if (!box) return;
  const sales = filteredSales();
  box.innerHTML = salesReportHTML({
    summary: summarizeSales(sales, catalogs),
    sales,
    catalogs,
    truncated: salesTruncated,
    periodLabel: salesPeriodLabel(lastSalesRange),
    printedAt: new Date(),
  });
}

async function loadSales(catalogs) {
  const err = document.getElementById("salesErr");
  const range = rangeFor(salesPeriod, new Date(), salesPeriod === "custom" ? { from: salesFrom, to: salesTo } : undefined);
  lastSalesRange = range;
  if (!range) {
    salesItems = [];
    salesTruncated = false;
    if (err) err.textContent = "Revisa las fechas: el periodo no es válido.";
    renderSalesReport(catalogs);
    return;
  }
  try {
    const { items, truncated } = await store.listSales({ start: range.start, end: range.end });
    salesItems = items;
    salesTruncated = truncated;
    if (err) err.textContent = "";
    renderSalesReport(catalogs);
  } catch (e) {
    if (err) err.textContent = describeError(e);
  }
}

function bindSales(catalogs) {
  const periodGroup = document.getElementById("salesPeriod");
  const catalogSel = document.getElementById("salesCatalog");
  const customBox = document.getElementById("salesCustom");
  const fromIn = document.getElementById("salesFrom");
  const toIn = document.getElementById("salesTo");
  periodGroup?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-sales-period]");
    if (!btn) return;
    salesPeriod = btn.dataset.salesPeriod;
    periodGroup.querySelectorAll("[data-sales-period]").forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.classList.toggle("btn-primary", active);
      b.classList.toggle("btn-outline-secondary", !active);
      b.setAttribute("aria-pressed", String(active));
    });
    if (customBox) customBox.hidden = salesPeriod !== "custom";
    await loadSales(catalogs);
  });
  catalogSel?.addEventListener("change", () => {
    salesCatalog = catalogSel.value;
    renderSalesReport(catalogs);
  });
  [fromIn, toIn].forEach((inp) => inp?.addEventListener("change", async () => {
    salesFrom = fromIn?.value ?? "";
    salesTo = toIn?.value ?? "";
    if (salesPeriod === "custom") await loadSales(catalogs);
  }));
  document.getElementById("salesCsv")?.addEventListener("click", () => {
    const csv = `\uFEFF${salesToCsv(filteredSales(), catalogs)}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = salesCsvName(lastSalesRange);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });
  document.getElementById("salesPrint")?.addEventListener("click", () => window.print());
  document.getElementById("salesRecalculate")?.addEventListener("click", async (e) => {
    if (!(await confirmAction({
      type: "info",
      title: "Recalcular totales de ventas",
      message: "¿Recalcular los totales del Resumen desde las ventas registradas?",
      confirmText: "Recalcular",
      opener: e.currentTarget,
    }))) return;
    try {
      const { updated } = await store.recalculateSaleCounters();
      currentCtx.toast(`Totales recalculados: ${updated} productos`);
      await showAdmin(currentCtx);
    } catch (err) { currentCtx.toast(describeError(err)); }
  });
  document.getElementById("salesReport")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-void]");
    if (!btn) return;
    const sale = salesItems.find((s) => String(s.id) === btn.dataset.void);
    if (!(await confirmAction({
      type: "danger",
      title: "Anular venta",
      message: sale
        ? `¿Anular la venta de «${sale.productName}» por ${formatPrice(sale.salePrice, APP)}? La pieza vuelve al inventario.`
        : "¿Anular esta venta? La pieza vuelve al inventario.",
      confirmText: "Anular",
      opener: btn,
    }))) return;
    try {
      const ok = await store.voidSale(btn.dataset.void);
      if (ok) {
        currentCtx.toast("Venta anulada");
        await showAdmin(currentCtx);
      } else {
        currentCtx.toast("No se pudo anular");
      }
    } catch (err) { currentCtx.toast(describeError(err)); }
  });
  loadSales(catalogs);
}

function bindAdmin(catalogs, list, priv, currentSite) {
  document.getElementById("out").addEventListener("click", () => authM.signOut(auth));
  document.getElementById("btnClear").addEventListener("click", resetForm);
  document.getElementById("waSave").addEventListener("click", onSaveContact);
  document.getElementById("catSave").addEventListener("click", () => onSaveCatalog(catalogs));
  // RF-40: tocar un emoji de la cuadrícula rellena el campo Icono.
  document.getElementById("emojiGrid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-emoji]");
    if (btn) document.getElementById("catIcon").value = btn.dataset.emoji;
  });
  document.getElementById("catCancel").addEventListener("click", resetCatalogForm);
  document.getElementById("orphanAssign")?.addEventListener("click", async () => {
    const target = catalogs[0];
    const ids = missingCatalog(list).map((p) => p.id);
    if (!target || !ids.length) return;
    if (!(await confirmAction({
      type: "info",
      title: "Asignar catálogo",
      message: `¿Asignar los productos sin catálogo a ${target.name}?`,
      opener: document.getElementById("orphanAssign"),
    }))) return;
    const err = document.getElementById("orphanErr");
    try {
      const n = await store.assignCatalog(ids, target.id);
      currentCtx.toast(`${n} producto(s) asignados a ${target.name}`);
      await showAdmin(currentCtx);
    } catch (e) {
      if (err) err.textContent = describeError(e);
    }
  });
  ["price", "cost"].forEach((id) => document.getElementById(id).addEventListener("input", updMargin));
  document.getElementById("stock").addEventListener("input", updStockPreview);
  document.getElementById("preorder")?.addEventListener("change", updPreorderFields);
  document.getElementById("files").addEventListener("change", async (e) => {
    const input = e.target;
    const files = [...input.files];
    input.value = "";
    if (!files.length) return;
    const job = ++photoJob;
    const errEl = document.querySelector('[data-e="photos"]');
    const errors = [];
    setPhotosProcessing(true);
    try {
      for (let i = 0; i < files.length; i++) {
        if (job !== photoJob) return;
        if (photos.length >= MAX_PHOTOS) {
          currentCtx.toast("Máximo 4 fotografías.");
          break;
        }
        try {
          const dataUrl = await compressImage(files[i], {
            maxOriginalBytes: MAX_ORIGINAL_BYTES,
            maxPhotoBytes: MAX_PHOTO_BYTES,
          });
          if (job !== photoJob) return;
          photos.push(dataUrl);
          drawSlots();
        } catch (err) {
          if (job !== photoJob) return;
          errors.push(`Foto ${i + 1}: ${err?.message || "No se pudo procesar la foto."}`);
        }
      }
    } finally {
      if (job === photoJob) {
        setPhotosProcessing(false);
        if (errEl) errEl.textContent = errors.join(" ");
        if (errors.length) {
          await showAlert({
            type: "warning",
            title: "Algunas fotos no se pudieron agregar",
            message: "Estas fotos se rechazaron:",
            items: errors,
            opener: input,
          });
        }
      }
    }
  });
  f().addEventListener("submit", onSave);
  currentCtx.app.querySelectorAll("[data-create-in]").forEach((b) => b.addEventListener("click", () => startNewProduct(b.dataset.createIn)));
  currentCtx.app.querySelectorAll("[data-edit-catalog]").forEach((b) => b.addEventListener("click", () => editCatalog(b.dataset.editCatalog, catalogs)));
  bindTabs();
  bindRowMenuOutside();
  bindInventory(list, catalogs, priv);
  bindReservations(list, catalogs, priv, currentSite);
  bindSales(catalogs);
  bindSiteSettings();
}

async function editProduct(id, priv) {
  const p = await store.getProduct(id);
  const entry = priv?.[id] ?? {};
  const { stock, sold } = resolveStock(p, entry);
  editId = id; editSold = sold; photos = [...p.photos];
  photoJob++;
  setPhotosProcessing(false);
  document.getElementById("ft").textContent = "Editar producto";
  ["name", "description"].forEach((k) => (document.getElementById(k).value = p[k] ?? ""));
  document.getElementById("price").value = p.price ?? "";
  document.getElementById("cost").value = entry.cost ?? "";
  document.getElementById("stock").value = stock;
  document.getElementById("catalogId").value = catalogOf(p);
  document.getElementById("preorder").checked = fulfillmentOf(p) === "preorder";
  drawSlots(); updMargin(); updPreorderFields();
  activateTab("crear");
  f().scrollIntoView({ behavior: "smooth" });
}

async function onSave(e) {
  e.preventDefault();
  if (processingPhotos) return;
  const btn = document.getElementById("save");
  const { data, cost, stock } = buildProduct({ name: fv("name"), description: fv("description"), price: fv("price"), cost: fv("cost"), stock: fv("stock"), catalogId: fv("catalogId"), preorder: document.getElementById("preorder").checked });
  const photoCheck = validatePhotos(photos);
  const { valid, errors } = validateProduct({ ...data, cost, stock }, photos.length);
  if (!photoCheck.valid) errors.photos = photoCheck.error;
  document.querySelectorAll("[data-e]").forEach((el) => (el.textContent = errors[el.dataset.e] ?? ""));
  if (!valid || !photoCheck.valid) {
    const result = await showAlert({
      type: "warning",
      title: "Revisa los datos",
      message: "Faltan o hay datos inválidos:",
      items: describeProductErrors(errors),
      confirmText: "Corregir",
      opener: btn,
    });
    if (result === "confirm") {
      const fieldId = firstInvalidFieldId(errors);
      const field = fieldId ? document.getElementById(fieldId) : null;
      if (field) {
        field.focus();
        field.scrollIntoView?.({ behavior: "smooth", block: "center" });
      }
    }
    return;
  }
  const wasEdit = Boolean(editId);
  const savedCatalogId = data.catalogId;
  const catalogSelect = document.getElementById("catalogId");
  const catalogName = catalogSelect?.selectedOptions?.[0]?.textContent?.trim() || savedCatalogId || "";
  btn.disabled = true; btn.textContent = "Guardando…";
  try {
    const thumb = await resizeDataUrl(photos[0]);
    await store.saveProduct({ id: editId, data, cost, stock, photos, thumb });
    await showAdmin(currentCtx);
    const result = await showAlert({
      type: "success",
      title: wasEdit ? "Cambios guardados" : "Producto creado",
      message: wasEdit
        ? `«${data.name}» se actualizó en ${catalogName}.`
        : `«${data.name}» se guardó en ${catalogName}.`,
      confirmText: "Ver inventario",
      ...(wasEdit ? {} : { cancelText: "Crear otro" }),
      opener: btn,
    });
    if (result === "confirm") {
      activateTab("inventario");
    } else if (result === "cancel") {
      // Crear otro: showAdmin ya limpió el formulario; se conserva el catálogo elegido.
      resetForm();
      const select = document.getElementById("catalogId");
      if (select && savedCatalogId) select.value = savedCatalogId;
      activateTab("crear");
      document.getElementById("name")?.focus();
    }
  } catch (err) {
    console.error(err);
    await showAlert({
      type: "danger",
      title: "Algo salió mal",
      message: describeError(err),
      opener: btn,
    });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Guardar producto"; }
  }
}

/* RF-16: `ctx` trae usuario, app, toast, products(), loadCatalogs() y reseteos de caché. */
export async function showAdmin(ctx) {
  currentCtx = ctx;
  const $app = ctx.app;
  if (!ctx.user) {
    $app.innerHTML = loginHTML();
    document.getElementById("login").addEventListener("submit", async (e) => {
      e.preventDefault();
      try { await authM.signInWithEmailAndPassword(auth, e.target.em.value, e.target.pw.value); }
      catch { document.getElementById("lerr").textContent = "Correo o contraseña incorrectos."; }
    });
    return;
  }
  ctx.resetProductsCache();
  const [list, priv, catalogs] = await Promise.all([ctx.products(), store.listPrivate(), ctx.loadCatalogs()]);
  // RF-11: número actual de WhatsApp (site/contact); respaldo config.js; si falla la lectura, vacío
  let currentWa = "";
  try { currentWa = resolveWhatsapp(await store.getContact(), APP.whatsapp); }
  catch { currentWa = APP.whatsapp; }
  // RF-18: ajustes actuales del sitio (site/settings); si falla la lectura, caché/predeterminados
  let currentSite = normalizeSite(DEFAULT_SITE);
  try { currentSite = normalizeSite(await store.getSiteSettings()); }
  catch { currentSite = loadSiteCache(siteStorage()); }
  // RF-32: estadísticas de vistas para la tarjeta «Más vistos» del Resumen.
  // Si la consulta falla se muestra el mensaje de vacío, sin romper el panel.
  let topStats = [];
  try { topStats = await store.listTopStats(TOP_ADMIN_COUNT); }
  catch { topStats = []; }
  const topAdminItems = pickTop(topStats, list, { count: TOP_ADMIN_COUNT, minViews: 1 });
  const topAdminCard = `<section class="top-admin-card card" aria-label="Más vistos">
      <div class="card-header"><h3>Más vistos</h3></div>
      ${topAdminItems.length
        ? `<ol class="top-admin-list">${topAdminItems.map((it) => `<li><span class="top-admin-name">${h(it.product.name ?? "")}</span><strong class="top-admin-views">${h(`${it.views} ${it.views === 1 ? "vista" : "vistas"}`)}</strong></li>`).join("")}</ol>`
        : `<p class="msg">${h("Aún no hay vistas registradas.")}</p>`}
      <p class="hint">${h("Las vistas se cuentan una vez por visitante y sesión.")}</p>
    </section>`;
  const contactCard = `<section class="contact-card card" id="contactCard" aria-label="Contacto de WhatsApp">
      <div class="card-header"><h3>Contacto de WhatsApp</h3></div>
      <div class="form-group"><label for="waNumber">Número de WhatsApp</label>
      <input class="form-control" type="tel" id="waNumber" inputmode="tel" enterkeyhint="next" autocomplete="off" value="${h(currentWa)}" placeholder="código de país + número, sin + ni espacios. Ej. 52XXXXXXXXXX"></div>
      <p class="err" id="waErr" role="alert"></p>
      <p class="contact-actions"><button type="button" class="btn btn-primary" id="waSave">Guardar</button></p>
    </section>`;
  const eyeSupported = typeof window !== "undefined" && typeof window.EyeDropper === "function";
  const eyeHidden = eyeSupported ? "" : " hidden";
  const siteCard = `<section class="site-settings-card card" id="siteCard" aria-label="Apariencia y pie de página">
      <div class="card-header"><h3>Apariencia y pie de página</h3></div>
      <div class="form-group"><label for="siteName">Nombre del sitio</label>
      <input class="form-control" id="siteName" type="text" maxlength="60" autocomplete="off"></div>
      <div class="form-group"><label for="siteFooterText">Texto del pie de página</label>
      <input class="form-control" id="siteFooterText" type="text" maxlength="120" autocomplete="off"></div>
      <div class="color-grid">
        <div class="form-group color-field">
          <label for="siteMainColor">Principal</label>
          <div class="color-row">
            <input type="color" id="siteMainColor" aria-label="Color principal">
            <input class="form-control" type="text" id="siteMainHex" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Principal en hexadecimal">
            <button type="button" class="btn btn-outline-secondary btn-sm color-eye" id="siteMainEye"${eyeHidden}>Cuentagotas</button>
          </div>
          <p class="err" id="siteMainHexErr" role="alert"></p>
        </div>
        <div class="form-group color-field">
          <label for="siteHeaderColor">Encabezado</label>
          <div class="color-row">
            <input type="color" id="siteHeaderColor" aria-label="Color del encabezado">
            <input class="form-control" type="text" id="siteHeaderHex" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Encabezado en hexadecimal">
            <button type="button" class="btn btn-outline-secondary btn-sm color-eye" id="siteHeaderEye"${eyeHidden}>Cuentagotas</button>
          </div>
          <p class="err" id="siteHeaderHexErr" role="alert"></p>
        </div>
        <div class="form-group color-field">
          <label for="siteFooterColor">Pie</label>
          <div class="color-row">
            <input type="color" id="siteFooterColor" aria-label="Color del pie">
            <input class="form-control" type="text" id="siteFooterHex" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Pie en hexadecimal">
            <button type="button" class="btn btn-outline-secondary btn-sm color-eye" id="siteFooterEye"${eyeHidden}>Cuentagotas</button>
          </div>
          <p class="err" id="siteFooterHexErr" role="alert"></p>
        </div>
      </div>
      <p class="site-logo-colors"><button type="button" class="btn btn-outline-secondary" id="siteLogoColors">Aplicar colores del logo</button></p>
      <div class="site-preview list-group" id="sitePreview" aria-label="Vista previa del sitio">
        <div class="site-preview-header list-group-item" id="sitePreviewHeader">
          <span class="site-preview-brand" id="sitePreviewBrand">El Flamingo</span>
          <span class="site-preview-btn" id="sitePreviewBtn">Botón</span>
        </div>
        <div class="site-preview-body list-group-item">Vista previa del encabezado, botones y pie</div>
        <div class="site-preview-footer list-group-item" id="sitePreviewFooter">
          <p class="site-preview-footer-text" id="sitePreviewFooterText"></p>
          <div class="site-preview-socials" id="sitePreviewSocials"></div>
        </div>
      </div>
      <div class="socials-admin">
        <h4>Redes sociales</h4>
        <div class="form-group"><label for="socialUrl">Enlace de red social</label></div>
        <div class="social-add-row">
          <input class="form-control" id="socialUrl" type="text" inputmode="url" autocomplete="off" placeholder="https://instagram.com/tienda">
          <button type="button" class="btn btn-primary" id="socialAdd">Agregar</button>
        </div>
        <p class="err" id="socialErr" role="alert"></p>
        <div id="socialList" class="social-list list-group"></div>
      </div>
      <div class="top-viewed-settings">
        <h4>Más vistos</h4>
        <div class="form-group custom-control custom-switch check"><input type="checkbox" class="custom-control-input" id="siteShowTopViewed"><label class="custom-control-label" for="siteShowTopViewed">Mostrar la sección Más vistos en el inicio</label></div>
        <div class="form-group custom-control custom-switch check"><input type="checkbox" class="custom-control-input" id="siteShowViewCounts"><label class="custom-control-label" for="siteShowViewCounts">Mostrar el número de vistas</label></div>
      </div>
      <p class="err" id="siteErr" role="alert"></p>
      <p class="site-settings-actions">
        <button type="button" class="btn btn-primary" id="siteSave">Guardar cambios</button>
        <button type="button" class="btn btn-outline-secondary" id="siteReset">Restablecer valores</button>
      </p>
    </section>`;
  // RF-13: botones para crear un producto directamente en un catálogo (icono fi-rr-plus)
  const createButtons = `<section class="catalog-create-row card" aria-label="Crear producto en un catálogo">
      <div class="card-header"><h3>Crear producto en</h3></div>
      <div class="catalog-create-buttons">${catalogs.map((c) => `<button type="button" class="btn btn-outline-secondary" data-create-in="${h(c.id)}">${iconHTML("fi-rr-plus")}Crear en ${h(c.name)}</button>`).join("")}</div>
    </section>`;
  const catalogOptions = catalogs.map((c) => `<option value="${h(c.id)}">${h(c.name)}</option>`).join("");
  const inventoryCatalogOptions = `<option value="">Todos</option>${catalogs.map((c) => `<option value="${h(c.id)}">${h(c.name)}</option>`).join("")}`;
  // Iconos: el del catálogo (validado) y fi-rr-edit.
  const catalogRows = catalogs.map((c) => `<div class="catalog-admin-row list-group-item">
      ${iconHTML(c.icon)}
      <span class="n">${h(c.name)}</span>
      <button type="button" class="btn btn-outline-secondary btn-sm" data-edit-catalog="${h(c.id)}">${iconHTML("fi-rr-edit")}Editar</button>
    </div>`).join("");
  const catalogCard = `<section class="catalog-form card" id="catalogCard" aria-label="Nuevo catálogo">
      <div class="card-header"><h3 id="catalogFormTitle">Nuevo catálogo</h3></div>
      <div class="form-group"><label for="catName">Nombre</label><input class="form-control" id="catName" maxlength="40">
      <div class="err" data-ce="name"></div></div>
      <div class="form-group"><label for="catIcon">Icono</label><input class="form-control" id="catIcon" value="fi-rr-box" autocomplete="off">
      <p class="hint">Pega un emoji o una clase de Uicons (flaticon.com/uicons)</p>
      <div class="emoji-grid" id="emojiGrid" aria-label="Emojis para el icono">${EMOJI_CHOICES.map((emoji) => `<button type="button" class="btn btn-outline-secondary emoji-choice" data-emoji="${h(emoji)}" aria-label="Usar emoji ${h(emoji)}">${iconHTML(emoji)}</button>`).join("")}</div></div>
      <p class="err" id="catErr" role="alert"></p>
      <p class="catalog-form-actions"><button type="button" class="btn btn-primary" id="catSave">Crear catálogo</button><button type="button" class="btn btn-outline-secondary" id="catCancel">Cancelar</button></p>
      <h4>Catálogos existentes</h4>
      <div class="catalog-admin-list list-group">${catalogRows}</div>
    </section>`;
  // RF-19: productos antiguos sin catalogId; se asignan al primer catálogo.
  const orphans = missingCatalog(list);
  const firstCatalog = catalogs[0] ?? null;
  const orphanCard = `<section class="catalog-form card" id="orphanCard" aria-label="Productos sin catálogo">
      <div class="card-header"><h3>Productos sin catálogo</h3></div>
      <p class="hint" id="orphanCount">${h(`${orphans.length} producto(s) sin catálogo`)}</p>
      <p class="catalog-form-actions"><button type="button" class="btn btn-primary" id="orphanAssign"${!orphans.length || !firstCatalog ? " disabled" : ""}>Asignarles ${h(firstCatalog?.name ?? "")}</button></p>
      <p class="err" id="orphanErr" role="alert"></p>
    </section>`;
  // RF-21: orden de DOM = orden visual; sin order de CSS.
  const createForm = `${createButtons}
    <form class="box card" id="pf" novalidate>
      <div class="card-header"><h3 id="ft">Nuevo producto</h3></div>
      <div class="form-group"><label for="files">Fotografías (1 a ${MAX_PHOTOS})</label><div class="slots" id="slots"></div>
      <input type="file" id="files" accept="image/*" multiple><div class="err" data-e="photos"></div></div>
      <div class="form-group"><label for="name">Nombre</label><input class="form-control" id="name" maxlength="80" enterkeyhint="next" autocomplete="off"><div class="err" data-e="name"></div></div>
      <div class="form-group"><label for="catalogId">Catálogo</label><select class="custom-select" id="catalogId" enterkeyhint="next" autocomplete="off">${catalogOptions}</select><div class="err" data-e="catalogId"></div></div>
      <div class="form-group custom-control custom-switch preorder-switch"><input type="checkbox" class="custom-control-input" id="preorder"><label class="custom-control-label" for="preorder">Producto bajo pedido (sin precio ni existencias)</label></div>
      <p class="hint">Sin precio ni existencias: se cotiza por WhatsApp y el costo real se captura al registrar la venta.</p>
      <div id="priceCostFields">
      <div class="ef-row"><div class="form-group"><label for="price">Precio al público (${APP.currency})</label><div class="input-group"><div class="input-group-prepend"><span class="input-group-text">$</span></div><input class="form-control" id="price" inputmode="decimal" enterkeyhint="next" autocomplete="off"></div><div class="err" data-e="price"></div></div>
      <div class="form-group"><label for="cost">Precio de inversión</label><div class="input-group"><div class="input-group-prepend"><span class="input-group-text">$</span></div><input class="form-control" id="cost" inputmode="decimal" enterkeyhint="next" autocomplete="off"></div><div class="err" data-e="cost"></div></div></div>
      </div>
      <p id="mg" class="msg" style="padding:.3rem;text-align:left"></p>
      <div id="stockField" class="form-group">
      <label for="stock">Existencias</label><input class="form-control" id="stock" type="number" min="0" step="1" inputmode="numeric" enterkeyhint="next" autocomplete="off" value="1">
      <div class="err" data-e="stock"></div>
      </div>
      <p id="stockPreview" class="msg" style="padding:.3rem;text-align:left"></p>
      <div class="form-group"><label for="description">Descripción</label><textarea class="form-control" id="description" rows="4" maxlength="2000" enterkeyhint="next" autocomplete="off"></textarea><div class="err" data-e="description"></div></div>
      <p class="form-actions" style="display:flex;gap:.6rem"><button class="btn btn-primary" id="save">Guardar producto</button><button type="button" class="btn btn-outline-secondary" id="btnClear">Limpiar</button></p>
    </form>`;
  const inventoryPanel = `<div class="panel inventory-panel card">
      <div class="card-header"><h3>Productos (${list.length})</h3></div>
      <div class="inventory-filters">
        <div class="form-group filter-field"><label for="invCatalog">Catálogo</label><select class="custom-select" id="invCatalog">${inventoryCatalogOptions}</select></div>
        <div class="form-group filter-field filter-grow"><label for="invQ">Buscar por nombre</label><input class="form-control" id="invQ" type="search" value="${h(inventoryQuery)}" placeholder="Buscar producto" autocomplete="off"></div>
      </div>
      <div id="invList" class="list-group inventory-list"></div>
      <p class="inventory-more"><button type="button" class="btn btn-outline-secondary" id="invMore" hidden>Mostrar más</button></p>
    </div>`;

  const salesCatalogOptions = `<option value="">Todos</option>${catalogs.map((c) => `<option value="${h(c.id)}"${salesCatalog === c.id ? " selected" : ""}>${h(c.name)}</option>`).join("")}`;
  const salesPanel = `<div class="panel sales-panel card">
      <div class="card-header"><h3>Ventas</h3></div>
      <div class="sales-filters">
        <div class="form-group filter-field sales-period-field"><span class="sales-period-label" id="salesPeriodLabel">Periodo</span><div class="btn-group sales-period" role="group" aria-labelledby="salesPeriodLabel" id="salesPeriod">${SALES_PERIODS.map(([id, label]) => `<button type="button" class="btn btn-sm ${salesPeriod === id ? "btn-primary active" : "btn-outline-secondary"} sales-period-btn" data-sales-period="${h(id)}" aria-pressed="${salesPeriod === id}">${h(label)}</button>`).join("")}</div></div>
        <div class="form-group filter-field"><label for="salesCatalog">Catálogo</label><select class="custom-select" id="salesCatalog">${salesCatalogOptions}</select></div>
        <div class="form-group filter-field sales-custom" id="salesCustom"${salesPeriod === "custom" ? "" : " hidden"}>
          <label for="salesFrom">Desde</label><input class="form-control" type="date" id="salesFrom" value="${h(salesFrom)}">
          <label for="salesTo">Hasta</label><input class="form-control" type="date" id="salesTo" value="${h(salesTo)}">
        </div>
      </div>
      <p class="sales-actions"><button type="button" class="btn btn-outline-secondary" id="salesCsv">Descargar CSV</button><button type="button" class="btn btn-outline-secondary" id="salesPrint">Imprimir corte</button></p>
      <p class="err" id="salesErr" role="alert"></p>
      <div id="salesReport"><p class="msg">Cargando ventas…</p></div>
      <div class="sales-recalculate card">
        <div class="card-header"><h3>Totales del Resumen</h3></div>
        <div class="card-body"><p>Los totales del Resumen se calculan con las ventas registradas. Si algo no cuadra, puedes recalcularlos.</p>
        <p><button type="button" class="btn btn-outline-secondary" id="salesRecalculate">Recalcular totales de ventas</button></p></div>
      </div>
    </div>`;

  const reservationsPanel = `<div class="panel reservations-panel card">
      <div class="card-header"><h3>Apartados</h3></div>
      <div class="reservations-filters">
        <div class="form-group filter-field"><label for="resFilter">Estado</label><select class="custom-select" id="resFilter">
          <option value="nuevo"${reservationsFilter === "nuevo" ? " selected" : ""}>Nuevos</option>
          <option value="contactado"${reservationsFilter === "contactado" ? " selected" : ""}>Contactados</option>
          <option value="cerrado"${reservationsFilter === "cerrado" ? " selected" : ""}>Cerrados</option>
          <option value="all"${reservationsFilter === "all" ? " selected" : ""}>Todos</option>
        </select></div>
        <button type="button" class="btn btn-outline-secondary" id="resDeleteClosed">Borrar cerrados</button>
      </div>
      <p class="err" id="resErr" role="alert"></p>
      <div id="reservationsList"><p class="msg">Cargando apartados…</p></div>
    </div>`;

  const route = parseRoute(location.hash);
  const activeTab = route.name === "admin" ? route.tab : "resumen";
  // RF-23: resumen por catálogo con la lista que ya usa el panel
  // (ctx.loadCatalogs() aplica resolveCatalogs); se recalcula en cada
  // recarga del panel tras guardar, borrar o vender (showAdmin).
  const byCatalog = summarizeByCatalog(list, priv, catalogs);
  $app.innerHTML = `<div class="admin-head"><h2>Panel</h2><button class="btn btn-outline-secondary" id="out">Salir</button></div>
    ${tabsHTML(activeTab, ctx.newReservationsCount?.() ?? 0)}
    ${panel("resumen", activeTab, summaryHTML(summarize(list, priv)) + catalogSummaryHTML(byCatalog, investmentShares(byCatalog.rows)) + topAdminCard)}
    ${panel("crear", activeTab, createForm)}
    ${panel("inventario", activeTab, inventoryPanel)}
    ${panel("apartados", activeTab, reservationsPanel)}
    ${panel("ventas", activeTab, salesPanel)}
    ${panel("catalogos", activeTab, catalogCard + orphanCard)}
    ${panel("sitio", activeTab, contactCard + siteCard)}`;
  bindAdmin(catalogs, list, priv, currentSite);
  fillSiteForm(currentSite);
  resetCatalogForm();
  resetForm();
  activateTab(activeTab, { updateHash: false });
}
