// RF-33: instantáneas locales solo con campos públicos (sin DOM ni Firebase).
// Ver ADR 0016: qué se guarda, política de 24 horas y revalidación en segundo plano.
export const SNAPSHOT_VERSION = 1;
export const SNAPSHOT_TTL_MS = 86400000;
export const MAX_SNAPSHOT_BYTES = 600000;
export const PREFIX = "elflamingo.snap.v1:";

const ALLOWED_FIELDS = ["id", "name", "description", "price", "availability", "fulfillment", "thumb", "photoCount", "catalogId"];

function toMillisValue(v) {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v.toMillis === "function") {
    const n = v.toMillis();
    return Number.isFinite(n) ? n : null;
  }
  if (Number.isFinite(v.seconds)) {
    const ns = Number.isFinite(v.nanoseconds) ? v.nanoseconds : 0;
    return v.seconds * 1000 + Math.floor(ns / 1e6);
  }
  return null;
}

/* Solo campos públicos permitidos; cualquier otro (cost, stock, sold, ventas,
 * apartados, datos del admin...) se descarta. `createdAt` queda en milisegundos
 * si trae toMillis, seconds o es un número; si no, se omite. */
export function toSnapshotProduct(p) {
  if (!p || typeof p !== "object") return p;
  const out = {};
  for (const f of ALLOWED_FIELDS) {
    if (p[f] !== undefined) out[f] = p[f];
  }
  const createdAt = toMillisValue(p.createdAt);
  if (createdAt != null) out.createdAt = createdAt;
  return out;
}

const PRIVATE_HINTS = ["cost", "stock", "sold", "saleCost", "saleCount", "saleRevenue", "saleRevenueCosted", "soldAt"];
const PRODUCT_HINTS = ["thumb", "price", "availability", "photoCount", "fulfillment", "description"];
const hasAny = (o, ks) => ks.some((k) => k in o);

/* Recorta los campos privados de cualquier producto en los datos guardados.
 * Los catálogos (id/name/icon/order, sin campos de producto) quedan como están. */
function sanitizeData(data) {
  if (Array.isArray(data)) {
    return data.map((item) => {
      if (item && typeof item === "object" && (hasAny(item, PRODUCT_HINTS) || hasAny(item, PRIVATE_HINTS))) {
        return toSnapshotProduct(item);
      }
      return item;
    });
  }
  if (data && typeof data === "object" && (hasAny(data, PRODUCT_HINTS) || hasAny(data, PRIVATE_HINTS))) {
    return toSnapshotProduct(data);
  }
  return data;
}

function fullKey(key) {
  const k = String(key ?? "");
  return k.startsWith(PREFIX) ? k : PREFIX + k;
}

function storageKeys(storage) {
  if (!storage) return [];
  try {
    if (typeof storage.key === "function" && typeof storage.length === "number") {
      const out = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k != null) out.push(k);
      }
      return out;
    }
    if (typeof storage.keys === "function") return [...storage.keys()];
    if (typeof storage === "object") return Object.keys(storage);
  } catch { /* storage que falla: sin claves */ }
  return [];
}

function savedAtOf(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  for (const f of ["savedAt", "savedAtMs", "timestamp", "ts", "time", "at", "writtenAt"]) {
    if (Number.isFinite(parsed[f])) return parsed[f];
  }
  return null;
}

function parseEntry(raw) {
  if (typeof raw !== "string") return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function readSnapshot(storage, key, now = Date.now()) {
  try {
    if (!storage || typeof storage.getItem !== "function") return null;
    const raw = storage.getItem(fullKey(key));
    if (raw == null) return null;
    const parsed = parseEntry(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const version = parsed.v ?? parsed.version;
    if (version !== undefined && version !== SNAPSHOT_VERSION) return null;
    const savedAt = savedAtOf(parsed);
    if (savedAt == null) return null;
    const ageMs = now - savedAt;
    if (ageMs > SNAPSHOT_TTL_MS) return null;
    const data = "data" in parsed ? parsed.data : (parsed.items ?? parsed.products ?? parsed.value);
    if (data === undefined) return null;
    return { data: sanitizeData(data), ageMs: Math.max(ageMs, 0), fresh: ageMs <= SNAPSHOT_TTL_MS };
  } catch {
    return null;
  }
}

/* Entradas con el prefijo ordenadas de más antigua a más reciente. */
function snapshotEntries(storage) {
  const entries = [];
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(PREFIX)) continue;
    let savedAt = 0;
    try {
      const parsed = parseEntry(storage.getItem(k));
      savedAt = savedAtOf(parsed) ?? 0;
    } catch { savedAt = 0; }
    entries.push({ key: k, savedAt });
  }
  return entries.sort((a, b) => a.savedAt - b.savedAt);
}

export function pruneSnapshots(storage, maxEntries = 12) {
  try {
    if (!storage) return 0;
    const keep = Number.isFinite(maxEntries) && maxEntries >= 0 ? Math.floor(maxEntries) : 12;
    const entries = snapshotEntries(storage);
    let removed = 0;
    for (const e of entries.slice(0, Math.max(0, entries.length - keep))) {
      try { storage.removeItem(e.key); removed++; } catch { /* se sigue podando */ }
    }
    return removed;
  } catch {
    return 0;
  }
}

export function writeSnapshot(storage, key, data, now = Date.now()) {
  try {
    if (!storage || typeof storage.setItem !== "function") return false;
    const sanitized = sanitizeData(data);
    const raw = JSON.stringify({ v: SNAPSHOT_VERSION, version: SNAPSHOT_VERSION, savedAt: now, data: sanitized });
    if (raw == null || raw.length > MAX_SNAPSHOT_BYTES) return false;
    const full = fullKey(key);
    try {
      storage.setItem(full, raw);
      return true;
    } catch {
      // Cuota llena: fuera las entradas más antiguas con el prefijo (se conserva
      // la más reciente) y reintento una sola vez. Nunca se lanza.
      const entries = snapshotEntries(storage).filter((e) => e.key !== full);
      for (const e of entries.slice(0, Math.max(0, entries.length - 1))) {
        try { storage.removeItem(e.key); } catch { /* se sigue */ }
      }
      try {
        storage.setItem(full, raw);
        return true;
      } catch {
        return false;
      }
    }
  } catch {
    return false;
  }
}

/* Fecha comparable de un producto: updatedAt si lo trae, si no createdAt;
 * Timestamp (toMillis/seconds), número o Date quedan en milisegundos. */
function timestampOf(p) {
  if (!p || typeof p !== "object") return null;
  return toMillisValue(p.updatedAt ?? p.createdAt);
}

/* Compara dos listas por id, availability, price, updatedAt/createdAt y thumb. */
export function sameList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  const byId = new Map();
  for (const item of b) {
    if (!item || typeof item !== "object" || item.id == null || byId.has(item.id)) return false;
    byId.set(item.id, item);
  }
  for (const item of a) {
    if (!item || typeof item !== "object" || item.id == null) return false;
    const other = byId.get(item.id);
    if (!other) return false;
    if (item.availability !== other.availability) return false;
    if (item.price !== other.price) return false;
    if (item.thumb !== other.thumb) return false;
    if (timestampOf(item) !== timestampOf(other)) return false;
  }
  return true;
}
