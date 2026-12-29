import { auth, authM } from "./firebase.js";
import * as store from "./store.js";
import { parseRoute } from "./router.js";
import { detailHTML, catalogNavHTML, homeHTML, catalogPageHTML, catalogsPageHTML, searchBarHTML, filterDialogHTML, socialsHTML, drawerHTML, newReservationsBadgeHTML, topViewedHTML } from "./views.js";
import { escapeHtml as h } from "./format.js";
import { APP } from "./config.js";
import { describeError } from "./errors.js";
import { initSettings } from "./settings-ui.js";
import { resolveWhatsapp } from "./contact.js";
import { DEFAULT_CATALOGS, resolveCatalogs, catalogOf } from "./catalogs.js";
import { iconHTML } from "./icons.js";
import { DEFAULT_FILTERS, parseFilterNumber, filterProducts, activeFilterCount } from "./filters.js";
import { VIEW_DELAY_MS, shouldCountView, markViewed, pickTop } from "./popularity.js";
import { effectiveCatalogId, needsFullLoad, mergePage, nextShown, PAGE_SIZE } from "./paging.js";
import { showAdmin } from "./admin.js";
import { DEFAULT_SITE, normalizeSite, readableTextColor, loadSiteCache, saveSiteCache } from "./site-settings.js";
import { showAlert, promptFields } from "./alerts.js";
import { validateReservationInput, allowReservation, waLinkForPhone, reservationErrorMessage } from "./reservations.js";
import { PREFIX as SNAPSHOT_PREFIX, toSnapshotProduct, readSnapshot, writeSnapshot, sameList } from "./snapshot-cache.js";
import "./pwa.js";

const $app = document.getElementById("app");
const $footer = document.getElementById("siteFooter");
let user = null, cache = null;
let filters = { ...DEFAULT_FILTERS };
let catalogsCache = null;
let currentSite = DEFAULT_SITE;
// RF-19: estado de la carga por tandas y de los conteos de las tarjetas.
let pagingCache = new Map(); // clave de catálogo → {items, cursor, done}
let pagingLoading = new Set();
let forceFullLoad = false; // índice inexistente: paginar en el navegador
let countsCache = new Map(); // catalogId → número o null (desconocido)
let countsRequested = new Set();
let filteredShown = PAGE_SIZE;
let filteredKey = null;
/* RF-31: listener de apartados nuevos (solo con sesión admin) y su conteo. */
let reservationsStop = null;
let newReservationsCount = 0;
/* RF-32: temporizador del conteo de vistas y caché de «Más vistos» de la portada. */
let viewTimer = null;
let topViewedCache = null;
let topViewedPromise = null;
/* RF-33: revalidación en segundo plano de instantáneas (sin duplicar) y token del detalle. */
let catalogsRefreshPromise = null;
const snapshotRefreshes = new Map();
let detailToken = 0;
// RF-20: solo decide el estado inicial del buscador plegable; el resto lo resuelve CSS.
const narrowScreen = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 760px)") : null;
/* RF-38: la barra de búsqueda del navbar se monta una sola vez y los
 * diálogos/filtros globales viven fuera de las páginas. */
let searchMounted = false;
let searchCatalogKey = null;

/* RF-20: helpers del encabezado móvil. */
function searchToggleVisible() {
  const toggle = document.getElementById("searchToggle");
  return Boolean(toggle && toggle.offsetParent !== null);
}

function collapseSearchPanel() {
  const panel = document.getElementById("searchPanel");
  const toggle = document.getElementById("searchToggle");
  if (!panel || !toggle || !searchToggleVisible()) return;
  panel.classList.add("search-collapsed");
  toggle.setAttribute("aria-expanded", "false");
}

function scrollToResults() {
  const target = $app.querySelector(".grid") ?? $app.querySelector(".msg");
  if (target) target.scrollIntoView({ block: "start" });
}

/* RF-38: hash de la lista según el catálogo elegido en los filtros. */
function listHashForFilters() {
  return filters.catalogId ? `#/c/${encodeURIComponent(filters.catalogId)}` : "#/";
}

/* RF-38: buscar o aplicar filtros desde cualquier ruta lleva a la lista. */
async function goToList() {
  const mobile = searchToggleVisible();
  collapseSearchPanel();
  const hash = listHashForFilters();
  let rendered = false;
  if (location.hash === hash) {
    await render();
    rendered = true;
  } else {
    location.hash = hash; // hashchange vuelve a renderizar en la lista
  }
  if (mobile && rendered) scrollToResults();
}

/* RF-38: actualiza la barra única sin repintarla: valor del campo (sin tocar
 * el campo enfocado al escribir, para no perder el foco), tipo elegido y
 * contador de filtros activos. */
function updateSearchBar(catalogs, displayFilters = filters) {
  const list = Array.isArray(catalogs) ? catalogs : (catalogsCache ?? []);
  const qInput = document.getElementById("filterQ");
  if (qInput && document.activeElement !== qInput) qInput.value = filters.q ?? "";
  const select = document.getElementById("filterCatalog");
  if (select) {
    const key = list.map((c) => c.id).join("|");
    if (key !== searchCatalogKey) {
      searchCatalogKey = key;
      select.replaceChildren();
      const allOpt = document.createElement("option");
      allOpt.value = "";
      allOpt.textContent = "Todos";
      select.append(allOpt);
      for (const c of list) {
        const opt = document.createElement("option");
        opt.value = c.id;
        opt.textContent = c.name;
        select.append(opt);
      }
    }
    select.value = displayFilters?.catalogId ?? "";
  }
  const count = activeFilterCount(filters);
  const btn = document.getElementById("openFilters");
  if (btn) {
    let badge = btn.querySelector(".filter-count");
    if (count > 0) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "badge badge-light filter-count";
        btn.append(badge);
      }
      badge.textContent = String(count);
      badge.setAttribute("aria-label", `${count} filtros activos`);
    } else {
      badge?.remove();
    }
  }
}

function syncFilterDialog() {
  const num = (n) => (typeof n === "number" && Number.isFinite(n) ? String(n) : "");
  const minPrice = document.getElementById("minPrice");
  const maxPrice = document.getElementById("maxPrice");
  const sort = document.getElementById("sort");
  const hideSold = document.getElementById("hideSold");
  if (minPrice) minPrice.value = num(filters.minPrice);
  if (maxPrice) maxPrice.value = num(filters.maxPrice);
  if (sort) sort.value = filters.sort ?? "recent";
  if (hideSold) hideSold.checked = Boolean(filters.hideSold);
}

/* RF-38: eventos de la barra única y del diálogo global, enlazados una vez. */
function bindSearchBarOnce() {
  const bar = document.getElementById("filtersBar");
  const dialog = document.getElementById("filters");
  if (!bar || !dialog) return;
  const qInput = document.getElementById("filterQ");
  const catalogSelect = document.getElementById("filterCatalog");

  bar.addEventListener("submit", async (e) => {
    e.preventDefault();
    filters = { ...filters, q: qInput.value, catalogId: catalogSelect.value };
    await goToList();
  });

  catalogSelect?.addEventListener("change", async () => {
    filters = { ...filters, catalogId: catalogSelect.value };
    await goToList();
  });

  document.getElementById("openFilters")?.addEventListener("click", () => {
    syncFilterDialog();
    dialog.showModal();
  });
  document.getElementById("closeFilters")?.addEventListener("click", () => dialog.close());

  document.getElementById("clearFilters")?.addEventListener("click", () => {
    document.getElementById("minPrice").value = "";
    document.getElementById("maxPrice").value = "";
    document.getElementById("sort").value = "recent";
    document.getElementById("hideSold").checked = false;
  });

  document.getElementById("applyFilters")?.addEventListener("click", async () => {
    filters = {
      ...filters,
      catalogId: catalogSelect?.value ?? filters.catalogId,
      minPrice: parseFilterNumber(document.getElementById("minPrice").value),
      maxPrice: parseFilterNumber(document.getElementById("maxPrice").value),
      sort: document.getElementById("sort").value,
      hideSold: document.getElementById("hideSold").checked,
    };
    dialog.close();
    await goToList();
  });
}

/* RF-38: monta la barra de búsqueda UNA sola vez en #searchSlot (con el
 * diálogo de filtros global junto al encabezado). */
function ensureSearchBar(catalogs, displayFilters) {
  const slot = document.getElementById("searchSlot");
  if (!slot) return;
  if (searchMounted) {
    updateSearchBar(catalogs, displayFilters);
    return;
  }
  const list = Array.isArray(catalogs) ? catalogs : (catalogsCache ?? []);
  slot.innerHTML = searchBarHTML(list, filters);
  document.querySelector(".top")?.insertAdjacentHTML("beforeend", filterDialogHTML(filters));
  searchMounted = true;
  searchCatalogKey = list.map((c) => c.id).join("|");
  bindSearchBarOnce();
  updateSearchBar(list, displayFilters);
}

function openDrawer() {
  const drawer = document.getElementById("drawer");
  const body = document.getElementById("drawerBody");
  if (!drawer || !body) return;
  body.innerHTML = drawerHTML({ user, socials: currentSite.socials });
  document.getElementById("menuBtn")?.setAttribute("aria-expanded", "true");
  if (!drawer.open) drawer.showModal();
}

function closeDrawer() {
  const drawer = document.getElementById("drawer");
  document.getElementById("menuBtn")?.setAttribute("aria-expanded", "false");
  if (drawer?.open) drawer.close();
}

function initHeader() {
  ensureSearchBar();
  const panel = document.getElementById("searchPanel");
  const toggle = document.getElementById("searchToggle");
  if (panel && toggle) {
    const collapsed = Boolean(narrowScreen?.matches);
    panel.classList.toggle("search-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.addEventListener("click", () => {
      const isCollapsed = panel.classList.toggle("search-collapsed");
      toggle.setAttribute("aria-expanded", String(!isCollapsed));
      if (!isCollapsed) document.getElementById("filterQ")?.focus();
    });
  }

  const menuBtn = document.getElementById("menuBtn");
  const drawer = document.getElementById("drawer");
  if (menuBtn && drawer) {
    menuBtn.addEventListener("click", openDrawer);
    document.getElementById("closeDrawer")?.addEventListener("click", closeDrawer);
    document.getElementById("closeDrawerX")?.addEventListener("click", closeDrawer);
    drawer.addEventListener("click", (e) => {
      // Clic fuera del contenido (backdrop) o en el botón Cerrar.
      if (e.target === drawer) closeDrawer();
      if (e.target.closest("#drawerSettings")) {
        closeDrawer();
        document.getElementById("settings")?.showModal();
        return;
      }
      // Al elegir un enlace se cierra el menú.
      if (e.target.closest("a[href]")) closeDrawer();
    });
    drawer.addEventListener("cancel", () => menuBtn.setAttribute("aria-expanded", "false"));
    drawer.addEventListener("close", () => menuBtn.setAttribute("aria-expanded", "false"));
  }
}

/* RF-18: aplica nombre, título, pie, redes y variables de color del sitio. */
export function applySite(site) {
  const s = normalizeSite(site);
  currentSite = s;
  document.title = `${s.siteName} · Catálogo`;
  const brand = document.getElementById("brandName");
  if (brand) brand.textContent = s.siteName;
  const footerText = document.getElementById("footerText");
  if (footerText) footerText.textContent = s.footerText;
  const footerSocials = document.getElementById("footerSocials");
  if (footerSocials) footerSocials.innerHTML = socialsHTML(s.socials);
  const style = document.documentElement.style;
  style.setProperty("--blue", s.mainColor);
  style.setProperty("--on-blue", readableTextColor(s.mainColor));
  style.setProperty("--navy", s.headerColor);
  style.setProperty("--on-navy", readableTextColor(s.headerColor));
  style.setProperty("--footer-bg", s.footerColor);
  style.setProperty("--footer-ink", readableTextColor(s.footerColor));
}

function getStorage() {
  try { return window.localStorage; } catch { return null; }
}

/* RF-32: sessionStorage para el conteo de vistas (null si no está disponible). */
function sessionStorageOrNull() {
  try { return window.sessionStorage; } catch { return null; }
}

function cancelViewTimer() {
  if (viewTimer != null) {
    clearTimeout(viewTimer);
    viewTimer = null;
  }
}

/* RF-18: primero la caché local; después Firestore (si falla, se queda la caché/predeterminados). */
async function initSite() {
  const storage = getStorage();
  applySite(loadSiteCache(storage));
  try {
    const remote = await store.getSiteSettings();
    const site = normalizeSite(remote);
    applySite(site);
    saveSiteCache(storage, site);
  } catch {
    // Sin conexión o sin permisos de lectura: se conserva lo aplicado desde la caché.
  }
}

const LOADING_HTML = '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span> <span class="sr-only">Cargando…</span> Cargando…';
const toast = (m) => { const t = document.getElementById("toast"); if (!t) return; const b = t.querySelector(".toast-body"); if (b) b.textContent = m; else t.textContent = m; t.className = "toast show"; setTimeout(() => (t.className = "toast"), 2500); };

/* RF-31: pinta el conteo de nuevos en todas las insignias (pestaña y Panel). */
function paintReservationsBadge(count) {
  document.querySelectorAll("[data-reservations-badge]").forEach((el) => {
    el.textContent = String(count);
    el.hidden = !(count > 0);
  });
}

function startReservationsListener() {
  if (reservationsStop) return;
  try {
    reservationsStop = store.watchNewReservations(({ items, added }) => {
      newReservationsCount = items.length;
      paintReservationsBadge(newReservationsCount);
      for (const r of added) toast(`Nuevo apartado: ${r.productName ?? ""}`);
    });
  } catch {
    reservationsStop = null;
  }
}

function stopReservationsListener() {
  if (reservationsStop) {
    try { reservationsStop(); } catch { /* ya cancelado */ }
    reservationsStop = null;
  }
  newReservationsCount = 0;
  paintReservationsBadge(0);
}
const products = async () => (cache ??= await store.listProducts());

/* RF-13: catálogos de Firestore superpuestos a los de fábrica; si falla, fábrica. */
async function loadCatalogs() {
  if (catalogsCache) return catalogsCache;
  try {
    catalogsCache = resolveCatalogs(await store.listCatalogs());
    // RF-33: la lista real también queda como instantánea para la próxima visita.
    writeSnapshot(getStorage(), "catalogs", catalogsCache, Date.now());
  }
  catch { catalogsCache = DEFAULT_CATALOGS; }
  return catalogsCache;
}

/* RF-33: catálogos de la instantánea local (sin ir a la red); null si no hay. */
function snapshotCatalogs() {
  if (catalogsCache) return catalogsCache;
  const snap = readSnapshot(getStorage(), "catalogs", Date.now());
  return snap && Array.isArray(snap.data) ? resolveCatalogs(snap.data) : null;
}

const pageSnapshotKey = (catalogId) => `page:${pageKey(catalogId)}`;

/* RF-33: si la lista real de catálogos no cambia, no se repinta; si cambia, se
 * re-pinta conservando el scroll. Solo mientras se sigue en la misma ruta. */
function refreshCatalogsInBackground(provisional, routeHash) {
  if (catalogsRefreshPromise) return catalogsRefreshPromise;
  catalogsRefreshPromise = (async () => {
    try {
      const fresh = resolveCatalogs(await store.listCatalogs());
      catalogsCache = fresh;
      writeSnapshot(getStorage(), "catalogs", fresh, Date.now());
      if (location.hash === routeHash && JSON.stringify(fresh) !== JSON.stringify(provisional)) {
        const y = window.scrollY;
        await render();
        window.scrollTo(0, y);
      }
    } catch { /* sin red: se queda lo pintado desde la instantánea */ }
    finally { catalogsRefreshPromise = null; }
  })();
  return catalogsRefreshPromise;
}

/* RF-19: clave de caché por catálogo ("" = Todos). */
const pageKey = (catalogId) => catalogId || "__all__";
const filteredKeyFor = (f) => JSON.stringify([f.catalogId, f.q, f.minPrice, f.maxPrice, f.sort, f.hideSold]);

/* Al guardar, borrar o vender desde el panel se invalidan todas las cachés. */
function resetPublicCaches() {
  cache = null;
  pagingCache.clear();
  pagingLoading.clear();
  countsCache.clear();
  countsRequested.clear();
  forceFullLoad = false;
  filteredShown = PAGE_SIZE;
  filteredKey = null;
  topViewedCache = null;
  topViewedPromise = null;
}

/* RF-19: conteos de las tarjetas, en segundo plano y sin bloquear la vista. */
function countsSnapshot(catalogs) {
  const out = {};
  for (const c of catalogs) out[c.id] = countsCache.has(c.id) ? countsCache.get(c.id) : null;
  return out;
}

function paintCounts() {
  $app.querySelectorAll("[data-catalog-count]").forEach((el) => {
    const id = el.dataset.catalogCount;
    if (!countsCache.has(id)) return;
    const n = countsCache.get(id);
    if (typeof n === "number" && Number.isFinite(n)) {
      el.textContent = `${n} productos`;
      el.hidden = false;
    } else {
      el.textContent = "";
      el.hidden = true;
    }
  });
}

function loadCounts(catalogs) {
  for (const c of catalogs) {
    if (countsRequested.has(c.id)) continue;
    countsRequested.add(c.id);
    (async () => {
      try {
        countsCache.set(c.id, await store.countByCatalog(c.id));
      } catch {
        countsCache.set(c.id, null); // si falla, se oculta el número
      }
      paintCounts();
    })();
  }
}

/* RF-32: «Más vistos» de la portada, en segundo plano y cacheado en la sesión.
 * Si falla devuelve [] y no bloquea la carga de la lista. */
function canShowTopViewed() {
  return currentSite.showTopViewed === true
    && !String(filters.q ?? "").trim()
    && activeFilterCount(filters) === 0;
}

async function loadTopViewed() {
  if (topViewedCache) return topViewedCache;
  if (!topViewedPromise) {
    topViewedPromise = (async () => {
      try {
        const stats = await store.listTopStats(6);
        const products = (await Promise.all(stats.map((s) => store.getProductLite(s.id)))).filter(Boolean);
        topViewedCache = pickTop(stats, products);
      } catch (e) {
        console.warn(e?.message ?? "No se pudieron cargar los productos más vistos.");
        topViewedCache = [];
      }
      return topViewedCache;
    })();
  }
  return topViewedPromise;
}

function paintTopViewed() {
  if (!canShowTopViewed()) return;
  const anchor = $app.querySelector(".catalog-section") ?? $app.querySelector(".grid");
  if (!anchor) return;
  const slot = document.createElement("div");
  slot.className = "top-viewed-slot";
  slot.dataset.topViewedSlot = "";
  anchor.before(slot);
  loadTopViewed().then((items) => {
    if (!slot.isConnected || !canShowTopViewed()) return;
    slot.innerHTML = topViewedHTML(items, { showCounts: currentSite.showViewCounts === true });
  }).catch(() => { /* loadTopViewed ya avisó; sin sección */ });
}

/* RF-19: primera página de un catálogo; si ya está en memoria no se repite. */
async function fetchFirstPage(catalogId) {
  const key = pageKey(catalogId);
  if (pagingCache.has(key)) return pagingCache.get(key);
  const result = await store.listProductsPage({ catalogId, pageSize: PAGE_SIZE });
  const state = mergePage({ items: [], cursor: null, done: false }, result);
  pagingCache.set(key, state);
  // RF-33: la primera página real queda como instantánea (solo campos públicos).
  writeSnapshot(getStorage(), pageSnapshotKey(catalogId), state.items.map((p) => toSnapshotProduct(p)), Date.now());
  return state;
}

/* RF-33: revalidación en segundo plano de la primera página pintada desde la
 * instantánea. Si sameList no ve cambios no se repinta (solo se habilita el
 * botón o se marca el final); si hay cambios se re-pinta conservando el scroll.
 * El cursor solo existe tras la carga real (fetchFirstPage). */
function refreshPageInBackground(effective, snapshotItems, routeHash) {
  const key = pageKey(effective);
  if (snapshotRefreshes.has(key)) return snapshotRefreshes.get(key);
  const promise = (async () => {
    try {
      const freshState = await fetchFirstPage(effective);
      if (location.hash !== routeHash) return;
      if (sameList(snapshotItems, freshState.items.map((p) => toSnapshotProduct(p)))) {
        const box = $app.querySelector(".load-more");
        if (box) {
          if (freshState.done) box.innerHTML = '<p class="msg">No hay más productos</p>';
          else {
            const btn = box.querySelector("#loadMore");
            if (btn) btn.removeAttribute("disabled");
          }
        }
        return;
      }
      const y = window.scrollY;
      await render();
      window.scrollTo(0, y);
    } catch (e) {
      if (fallbackFromIndex(e) && location.hash === routeHash) await render();
      // Con cualquier otro error se conserva lo pintado desde la instantánea.
    } finally {
      snapshotRefreshes.delete(key);
    }
  })();
  snapshotRefreshes.set(key, promise);
  return promise;
}

/* RF-19: sin índice compuesto se avisa y se pagina en el navegador. */
function fallbackFromIndex(e) {
  if (e?.code !== "failed-precondition") return false;
  console.warn(e?.message ?? "Firestore no pudo paginar; se pagina en el navegador.");
  forceFullLoad = true;
  pagingCache.clear();
  return true;
}

/* RF-19: modo filtrado, todo cargado una vez y de 12 en 12. */
function applyFiltered(all, viewFilters) {
  const key = filteredKeyFor(viewFilters);
  if (key !== filteredKey) {
    filteredKey = key;
    filteredShown = PAGE_SIZE;
  }
  const filtered = filterProducts(all, viewFilters);
  return {
    items: filtered.slice(0, filteredShown),
    total: filtered.length,
    paging: { loading: false, done: filteredShown >= filtered.length, hasItems: filtered.length > 0 },
  };
}

async function render() {
  if (viewTimer != null) { clearTimeout(viewTimer); viewTimer = null; }
  detailToken++; // RF-33: invalida un detalle pendiente al navegar
  const r = parseRoute(location.hash);
  // RF-41: fuera del detalle el título vuelve al sitio (solo showDetail pone el producto).
  if (r.name !== "detail") document.title = `${currentSite.siteName} · Catálogo`;
  // RF-18: el pie público no se muestra en el panel admin.
  if ($footer) $footer.hidden = r.name === "admin";
  $app.innerHTML = `<p class="msg">${LOADING_HTML}</p>`;
  try {
    if (r.name === "list" || r.name === "catalog") {
      if (r.name === "catalog") filters = { ...filters, catalogId: r.id };
      // RF-33: con instantánea de catálogos se pinta al instante y se revalida
      // en segundo plano; sin ella, como hoy.
      const routeHash = location.hash;
      let catalogs = catalogsCache;
      if (!catalogs) {
        const catSnap = readSnapshot(getStorage(), "catalogs", Date.now());
        if (catSnap && Array.isArray(catSnap.data)) {
          catalogs = resolveCatalogs(catSnap.data);
          refreshCatalogsInBackground(catalogs, routeHash);
        }
      }
      if (!catalogs) catalogs = await loadCatalogs();
      const effective = effectiveCatalogId(filters, catalogs);
      const viewFilters = { ...filters, catalogId: effective };
      ensureSearchBar(catalogs, viewFilters);
      let items = [], paging = null, total = null;
      let full = forceFullLoad || needsFullLoad(filters);

      if (full) {
        ({ items, paging, total } = applyFiltered(await products(), viewFilters));
      } else if (pagingCache.has(pageKey(effective))) {
        const state = pagingCache.get(pageKey(effective));
        items = filterProducts(state.items, viewFilters);
        paging = { loading: pagingLoading.has(pageKey(effective)), done: state.done, hasItems: state.items.length > 0 };
        total = state.done ? state.items.length : null;
      } else {
        // RF-33: primera página desde la instantánea (válida ≤24 h), con
        // «Ver más productos» deshabilitado y sin cursor hasta la carga real.
        const pageSnap = readSnapshot(getStorage(), pageSnapshotKey(effective), Date.now());
        const snapshotItems = pageSnap && Array.isArray(pageSnap.data) && pageSnap.data.length
          ? pageSnap.data.map((p) => toSnapshotProduct(p))
          : null;
        if (snapshotItems) {
          items = filterProducts(snapshotItems, viewFilters);
          paging = { loading: false, done: false, hasItems: snapshotItems.length > 0, disabled: true };
          total = null;
          refreshPageInBackground(effective, snapshotItems, routeHash);
        } else {
          let state = null;
          try {
            state = await fetchFirstPage(effective);
          } catch (e) {
            if (!fallbackFromIndex(e)) throw e;
          }
          if (state) {
            items = filterProducts(state.items, viewFilters);
            paging = { loading: pagingLoading.has(pageKey(effective)), done: state.done, hasItems: state.items.length > 0 };
            total = state.done ? state.items.length : null;
          } else {
            full = true;
            ({ items, paging, total } = applyFiltered(await products(), viewFilters));
          }
        }
      }

      if (r.name === "list") {
        $app.innerHTML = catalogNavHTML(catalogs, effective)
          + homeHTML(catalogs, items, { filters: viewFilters, counts: countsSnapshot(catalogs), paging });
        paintCounts();
        paintTopViewed();
      } else {
        const catalog = catalogs.find((c) => c.id === r.id);
        $app.innerHTML = catalogNavHTML(catalogs, catalog ? catalog.id : null) + (catalog
          ? catalogPageHTML(catalog, items, { filters: viewFilters, catalogs, count: total, paging })
          : '<p class="alert alert-warning" role="alert">Catálogo no encontrado. <a href="#/">Ir al catálogo</a></p>');
        if (!catalog) return;
      }
      bindPageFilters({ route: r.name });
      bindPaging({ effective, full, viewFilters });
    } else if (r.name === "catalogs") {
      const catalogs = await loadCatalogs();
      loadCounts(catalogs);
      $app.innerHTML = catalogsPageHTML(catalogs, countsSnapshot(catalogs));
      paintCounts();
      ensureSearchBar(catalogs);
    } else if (r.name === "detail") await showDetail(r.id);
    else if (r.name === "admin") await showAdmin({
      user,
      app: $app,
      toast,
      products,
      loadCatalogs,
      resetProductsCache: resetPublicCaches,
      resetCatalogsCache: () => { catalogsCache = null; },
      applySite,
      newReservationsCount: () => newReservationsCount,
    });
    else $app.innerHTML = '<p class="alert alert-warning" role="alert">Página no encontrada. <a href="#/">Ir al catálogo</a></p>';
  } catch (e) {
    console.error(e);
    const msg = describeError(e);
    $app.innerHTML = `<p class="alert alert-danger" role="alert">${h(msg)}</p>`;
  }
}

/* RF-38: por página solo quedan «Limpiar filtros» del estado vacío y la
 * barra de fichas; la barra y el diálogo viven una vez en el navbar. */
function bindPageFilters({ route }) {
  const dialog = document.getElementById("filters");
  document.getElementById("clearFiltersEmpty")?.addEventListener("click", () => {
    filters = { ...DEFAULT_FILTERS };
    dialog?.close();
    syncFilterDialog();
    if (route === "catalog") location.hash = "#/";
    else render();
  });

  // RF-19: el enlace «Todos» equivale a elegir Todos en el selector.
  document.querySelector(".catalog-nav")?.addEventListener("click", (e) => {
    const link = e.target.closest("[data-catalog-id]");
    if (!link) return;
    filters = { ...filters, catalogId: link.dataset.catalogId ?? "" };
    if (location.hash === link.getAttribute("href")) render();
  });
}

/* RF-19: «Ver más productos» en modo paginado (Firestore) o filtrado (memoria). */
function bindPaging({ effective, full, viewFilters }) {
  const button = document.getElementById("loadMore");
  if (!button) return;

  button.addEventListener("click", async () => {
    if (full) {
      const all = await products();
      const filtered = filterProducts(all, viewFilters);
      filteredShown = nextShown(filteredShown, filtered.length);
      render();
      return;
    }

    const key = pageKey(effective);
    const state = pagingCache.get(key);
    if (!state || state.done || !state.cursor || pagingLoading.has(key)) return;
    pagingLoading.add(key);
    button.disabled = true;
    button.innerHTML = LOADING_HTML;
    try {
      const result = await store.listProductsPage({ catalogId: effective, pageSize: PAGE_SIZE, after: state.cursor });
      pagingCache.set(key, mergePage(state, result));
    } catch (e) {
      if (!fallbackFromIndex(e)) {
        console.error(e);
        toast(describeError(e));
      }
    } finally {
      pagingLoading.delete(key);
      render();
    }
  });
}

/* RF-33: producto ya conocido (lista en memoria —caché completa, páginas o
 * «Más vistos»— o instantáneas en localStorage) para pintar el detalle al instante. */
function findLocalProduct(id) {
  const pools = [];
  if (Array.isArray(cache)) pools.push(cache);
  for (const state of pagingCache.values()) if (Array.isArray(state?.items)) pools.push(state.items);
  if (Array.isArray(topViewedCache)) pools.push(topViewedCache.map((it) => it?.product).filter(Boolean));
  for (const pool of pools) {
    const found = pool.find((p) => p && String(p.id) === String(id));
    if (found) return found;
  }
  const storage = getStorage();
  if (storage) {
    try {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k || !k.startsWith(SNAPSHOT_PREFIX)) continue;
        const snap = readSnapshot(storage, k, Date.now());
        if (!snap || !Array.isArray(snap.data)) continue;
        const found = snap.data.find((p) => p && String(p.id) === String(id) && (p.thumb || p.name));
        if (found) return toSnapshotProduct(found);
      }
    } catch { /* sin caché utilizable: se carga como siempre */ }
  }
  return null;
}

async function showDetail(id) {
  const token = ++detailToken;
  const detailCurrent = () => token === detailToken;
  // Pinta el detalle completo (galería, acciones y conteo de vista). Con
  // photosLoading (pintado instantáneo RF-33) muestra un indicador discreto;
  // al llegar las fotos se vuelve a pintar y la galería queda reemplazada.
  const paintDetail = (p, catalogs, whatsapp, { photosLoading = false } = {}) => {
    if (!detailCurrent()) return;
    document.title = `${p.name} · ${currentSite.siteName}`;
    // RF-13: enlace de vuelta al catálogo del producto
    const catalog = catalogs.find((c) => c.id === catalogOf(p)) ?? null;
    $app.innerHTML = detailHTML(p, { pageUrl: location.href.split("#")[0] + "#/producto/" + encodeURIComponent(p.id), whatsapp, catalog });
    if (photosLoading) {
      const indicator = document.createElement("p");
      indicator.className = "msg photos-loading";
      indicator.dataset.photosLoading = "";
      indicator.innerHTML = '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span> <span class="sr-only">Cargando fotos…</span> Cargando fotos…';
      const mainPh = $app.querySelector(".main-ph");
      if (mainPh) mainPh.after(indicator);
      else $app.prepend(indicator);
    }
  // RF-32: contar la vista solo si el detalle lleva VIEW_DELAY_MS abierto
  // (una vez por sesión y producto, nunca con admin). Se cancela en render()
  // si el visitante sale antes; un error nunca interrumpe la vista.
  cancelViewTimer();
  viewTimer = setTimeout(async () => {
    viewTimer = null;
    try {
      const storage = sessionStorageOrNull();
      if (shouldCountView(storage, p.id, Boolean(user))) {
        await store.registerView(p.id);
        markViewed(storage, p.id);
      }
    } catch (e) {
      console.warn(e?.message ?? "No se pudo registrar la vista.");
    }
  }, VIEW_DELAY_MS);
  $app.querySelectorAll("[data-thumb]").forEach((b) => b.addEventListener("click", () => {
    document.getElementById("mainPh").src = p.photos[b.dataset.thumb];
    $app.querySelectorAll("[data-thumb]").forEach((x) => x.setAttribute("aria-current", x === b));
  }));
  // RF-30: apartar el producto desde el detalle (el botón solo existe si canReserve).
  const reserveBtn = document.getElementById("reserveBtn");
  reserveBtn?.addEventListener("click", async () => {
    let phoneText = "";
    let nameText = "";
    let checked = null;
    while (true) {
      const values = await promptFields({
        type: "info",
        title: "Apartar",
        message: "Usaremos tu teléfono solo para contactarte sobre este producto. Al continuar aceptas que te contactemos por este medio.",
        confirmText: "Apartar",
        opener: reserveBtn,
        fields: [
          { id: "phone", label: "Teléfono", value: phoneText, inputmode: "tel", autocomplete: "tel", required: true },
          { id: "name", label: "Nombre (opcional)", value: nameText, maxlength: 60 },
        ],
      });
      if (values === null) return;
      checked = validateReservationInput({ phone: values.phone, name: values.name });
      if (checked.valid) break;
      await showAlert({
        type: "warning",
        items: Object.values(checked.errors),
        confirmText: "Volver a intentarlo",
        opener: reserveBtn,
      });
      phoneText = values.phone ?? "";
      nameText = values.name ?? "";
    }
    if (!allowReservation(getStorage(), Date.now())) {
      await showAlert({
        type: "warning",
        message: "Has alcanzado el límite de apartados por ahora. Inténtalo de nuevo en un rato.",
        confirmText: "Aceptar",
        opener: reserveBtn,
      });
      return;
    }
    reserveBtn.disabled = true;
    let saveError = null;
    try {
      await store.createReservation(p, { phone: checked.phone, name: checked.name });
    } catch (e) {
      saveError = e;
    } finally {
      reserveBtn.disabled = false;
    }
    if (saveError) {
      await showAlert({
        type: "warning",
        message: reservationErrorMessage(saveError),
        confirmText: "Aceptar",
        opener: reserveBtn,
      });
      return;
    }
    const waLink = whatsapp ? waLinkForPhone(whatsapp, APP.defaultCountryCode, `Hola, aparté "${p.name}". Mi teléfono: ${checked.phone}`) : "";
    const result = await showAlert({
      type: "success",
      message: `Listo, apartamos «${p.name}» para ti. Te contactaremos pronto.`,
      confirmText: waLink ? "Avisar por WhatsApp" : "Aceptar",
      ...(waLink ? { cancelText: "Cerrar" } : {}),
      opener: reserveBtn,
    });
    if (result === "confirm" && waLink) window.open(waLink, "_blank", "noopener");
  });
  };

  // RF-33: si el producto ya está en memoria o en la instantánea, el detalle
  // se pinta al instante con la miniatura como foto principal; las fotos
  // completas llegan sin bloquear y reemplazan la galería.
  const local = findLocalProduct(id);
  if (local) {
    const localProduct = { ...local, photos: local.photos?.length ? local.photos : (local.thumb ? [local.thumb] : []) };
    paintDetail(localProduct, snapshotCatalogs() ?? [], APP.whatsapp, { photosLoading: true });
  }
  const [p, catalogs] = await Promise.all([store.getProduct(id), loadCatalogs()]);
  ensureSearchBar(catalogs);
  if (!detailCurrent()) return;
  if (!p) { $app.innerHTML = '<p class="alert alert-warning" role="alert">Este producto ya no existe. <a href="#/">Ver catálogo</a></p>'; return; }
  // RF-11: número de WhatsApp desde Firestore (site/contact); si falla, el de config.js
  let whatsapp = APP.whatsapp;
  try { whatsapp = resolveWhatsapp(await store.getContact(), APP.whatsapp); }
  catch { whatsapp = APP.whatsapp; }
  if (!detailCurrent()) return;
  paintDetail(p, catalogs, whatsapp);
}

/* ---------- Arranque ---------- */
window.addEventListener("hashchange", render);
initSettings();
initHeader();
initSite();
authM.onAuthStateChanged(auth, (u) => {
  const was = !!user; user = u;
  document.getElementById("adminLink").innerHTML = `${iconHTML("fi-rr-user")}${u ? "Panel" : "Admin"}${u ? newReservationsBadgeHTML(newReservationsCount) : ""}`;
  if (u) startReservationsListener();
  else stopReservationsListener();
  if (was !== !!u || !cache) render();
});
