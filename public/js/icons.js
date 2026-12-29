/* Iconos Uicons (RF-15): módulo puro, sin DOM ni Firebase.
 * El nombre se valida con normalizeIcon (catalogs.js); cualquier valor
 * inválido cae en fi-rr-box. extraClass es opcional y solo acepta clases
 * simples para no inyectar atributos.
 * RF-40: un emoji válido se pinta en un span.ef-emoji como texto escapado,
 * nunca como HTML ni con atributos inyectables. */
import { normalizeIcon, isEmojiIcon } from "./catalogs.js";
import { escapeHtml } from "./format.js";

const EXTRA_CLASS_RE = /^[A-Za-z0-9_-]+(?:\s+[A-Za-z0-9_-]+)*$/;

export function iconHTML(name, extraClass = "") {
  const icon = normalizeIcon(name);
  if (isEmojiIcon(icon)) {
    return `<span class="ef-emoji" aria-hidden="true">${escapeHtml(icon)}</span>`;
  }
  const extra = typeof extraClass === "string" ? extraClass.trim() : "";
  const classes = extra && EXTRA_CLASS_RE.test(extra) ? `fi ${icon} ${extra}` : `fi ${icon}`;
  return `<i class="${classes}" aria-hidden="true"></i>`;
}
