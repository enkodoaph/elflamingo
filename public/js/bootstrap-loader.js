/* RF-35: carga bajo demanda del JS de Bootstrap (jQuery slim + bundle 4.6.2).
 * Ningún código de la app lo llama todavía salvo pruebas; el que lo llame decide
 * qué hacer si rechaza. Inyecta los scripts en orden, una sola vez (singleton). */
import { BOOTSTRAP } from "./bootstrap-assets.js";

let pendingPromise = null;

function loadScript(asset) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = asset.src;
    script.integrity = asset.integrity;
    script.crossOrigin = "anonymous";
    script.async = false;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`No se pudo cargar ${asset.src}`));
    document.head.appendChild(script);
  });
}

/**
 * Inyecta jQuery slim y luego el bundle de Bootstrap 4.6.2 (con integrity y
 * crossorigin="anonymous"). Devuelve siempre la misma promesa: las llamadas
 * seguidas no vuelven a inyectar scripts. Si la carga falla, la promesa
 * rechaza sin romper la app; quien llama decide (try/catch).
 */
export function loadBootstrapJs() {
  if (!pendingPromise) {
    pendingPromise = (async () => {
      await loadScript(BOOTSTRAP.jquery);
      await loadScript(BOOTSTRAP.bundle);
    })();
  }
  return pendingPromise;
}
