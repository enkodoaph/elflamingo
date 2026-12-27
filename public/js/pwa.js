/* RF-34: registro del service worker y aviso de versión nueva (ver ADR 0017).
 * En localhost solo se registra con ?sw=1; ?nosw=1 desregistra, borra todas
 * las cachés y recarga sin ese parámetro. Todo error se ignora con warn. */
import { showAlert } from "./alerts.js";

function isLocalhost() {
  const host = location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

async function removeServiceWorkersAndCaches() {
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.map((r) => r.unregister()));
  if (typeof caches !== "undefined") {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  }
  const url = new URL(location.href);
  url.searchParams.delete("nosw");
  location.replace(url.toString());
}

let prompted = new WeakSet();
let updateRequested = false;

async function offerUpdate(waiting) {
  if (!waiting || prompted.has(waiting)) return;
  prompted.add(waiting);
  const result = await showAlert({
    type: "info",
    title: "Hay una versión nueva",
    message: "Hay una versión nueva de la app. Actualiza para ver los cambios.",
    confirmText: "Actualizar ahora",
    cancelText: "Después",
  });
  if (result === "confirm") {
    updateRequested = true;
    waiting.postMessage({ type: "SKIP_WAITING" });
  }
}

function watchRegistration(registration) {
  if (registration.waiting && navigator.serviceWorker.controller) {
    offerUpdate(registration.waiting).catch((e) => console.warn(e));
  }
  registration.addEventListener("updatefound", () => {
    const installing = registration.installing;
    if (!installing) return;
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed" && navigator.serviceWorker.controller) {
        offerUpdate(installing).catch((e) => console.warn(e));
      }
    });
  });
}

export async function initPwa() {
  const params = new URLSearchParams(location.search);
  if (params.get("nosw") === "1") {
    await removeServiceWorkersAndCaches();
    return;
  }
  if (!("serviceWorker" in navigator)) return;
  if (isLocalhost() && params.get("sw") !== "1") return;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!updateRequested) return;
    updateRequested = false;
    location.reload();
  });

  const registration = await navigator.serviceWorker.register("sw.js", { scope: "./" });
  watchRegistration(registration);
}

initPwa().catch((e) => console.warn(e));
