import test from "node:test";
import assert from "node:assert/strict";
import {
  SNAPSHOT_VERSION, SNAPSHOT_TTL_MS, MAX_SNAPSHOT_BYTES, PREFIX,
  toSnapshotProduct, readSnapshot, writeSnapshot, pruneSnapshots, sameList,
} from "../public/js/snapshot-cache.js";

/* Storage falso tipo localStorage (getItem/setItem/removeItem/key/length). */
function fakeStorage(initial = {}, { maxEntries = Infinity } = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (!map.has(k) && map.size >= maxEntries) {
        const e = new Error("quota"); e.name = "QuotaExceededError"; throw e;
      }
      map.set(k, String(v));
    },
    removeItem: (k) => { map.delete(k); },
  };
}

const NOW = 1_700_000_000_000;
const product = (over = {}) => ({
  id: "p1", name: "Bolsa", description: "Tejida", price: 100, availability: "disponible",
  fulfillment: "stock", thumb: "thumb-data", photoCount: 2, catalogId: "juguetes",
  createdAt: 1234, ...over,
});

test("constantes de la instantánea (RF-33)", () => {
  assert.equal(SNAPSHOT_VERSION, 1);
  assert.equal(SNAPSHOT_TTL_MS, 86400000);
  assert.equal(MAX_SNAPSHOT_BYTES, 600000);
  assert.equal(PREFIX, "elflamingo.snap.v1:");
});

test("toSnapshotProduct: solo campos públicos permitidos y createdAt en milisegundos", () => {
  const p = product({
    cost: 60, stock: 3, sold: 2, saleCost: 10, saleCount: 1, soldAt: "ayer",
    reservation: { phone: "55" }, photos: ["grande"], views: 99,
    adminNote: "secreto", updatedAt: 9999,
    createdAt: { toMillis: () => 4242 },
  });
  const snap = toSnapshotProduct(p);
  assert.deepEqual(snap, {
    id: "p1", name: "Bolsa", description: "Tejida", price: 100, availability: "disponible",
    fulfillment: "stock", thumb: "thumb-data", photoCount: 2, catalogId: "juguetes",
    createdAt: 4242,
  });
  for (const k of ["cost", "stock", "sold", "saleCost", "saleCount", "soldAt", "photos", "views", "updatedAt"]) {
    assert.ok(!(k in snap), `«${k}» no sobrevive`);
  }
  assert.equal(p.cost, 60, "no muta la entrada");
});

test("toSnapshotProduct: createdAt con seconds, número o ausente", () => {
  assert.equal(toSnapshotProduct(product({ createdAt: { seconds: 7 } })).createdAt, 7000);
  assert.equal(toSnapshotProduct(product({ createdAt: { seconds: 7, nanoseconds: 500000000 } })).createdAt, 7500);
  assert.equal(toSnapshotProduct(product({ createdAt: 123 })).createdAt, 123);
  assert.ok(!("createdAt" in toSnapshotProduct(product({ createdAt: "ayer" }))));
  assert.ok(!("createdAt" in toSnapshotProduct(product({ createdAt: undefined }))));
});

test("writeSnapshot + readSnapshot: ida y vuelta con edad y fresh", () => {
  const storage = fakeStorage();
  assert.equal(writeSnapshot(storage, "page:a", [toSnapshotProduct(product())], NOW), true);
  assert.ok([...storage.map.keys()][0].startsWith(PREFIX), "clave con el prefijo");
  const snap = readSnapshot(storage, "page:a", NOW + 1000);
  assert.equal(snap.fresh, true);
  assert.equal(snap.ageMs, 1000);
  assert.deepEqual(snap.data, [toSnapshotProduct(product())]);
  // También acepta la clave completa con prefijo.
  assert.deepEqual(readSnapshot(storage, `${PREFIX}page:a`, NOW + 1000).data, snap.data);
});

test("ningún campo privado sobrevive al guardar y leer (cost/stock/sold/ventas/apartados/admin)", () => {
  const storage = fakeStorage();
  const withPrivate = [product({ cost: 60, stock: 3, sold: 1, saleRevenue: 500, saleCost: 40, reservations: 2, isAdmin: true })];
  assert.equal(writeSnapshot(storage, "page:a", withPrivate, NOW), true);
  const snap = readSnapshot(storage, "page:a", NOW);
  assert.equal(snap.data.length, 1);
  for (const k of ["cost", "stock", "sold", "saleRevenue", "saleCost", "reservations", "isAdmin"]) {
    assert.ok(!(k in snap.data[0]), `«${k}» no queda guardado`);
  }
  const raw = storage.getItem(`${PREFIX}page:a`);
  for (const k of ["cost", "stock", "sold", "saleRevenue"]) assert.ok(!raw.includes(`"${k}":`), `el JSON guardado no trae «${k}»`);
});

test("readSnapshot: JSON roto, versión distinta y TTL vencido devuelven null", () => {
  const storage = fakeStorage();
  storage.setItem(`${PREFIX}page:rota`, "{esto no es json");
  assert.equal(readSnapshot(storage, "page:rota", NOW), null);

  assert.equal(writeSnapshot(storage, "page:a", [product()], NOW), true);
  const raw = JSON.parse(storage.getItem(`${PREFIX}page:a`));
  raw.v = 999; raw.version = 999;
  storage.setItem(`${PREFIX}page:a`, JSON.stringify(raw));
  assert.equal(readSnapshot(storage, "page:a", NOW), null, "versión distinta");

  assert.equal(writeSnapshot(storage, "page:b", [product()], NOW), true);
  assert.equal(readSnapshot(storage, "page:b", NOW + SNAPSHOT_TTL_MS + 1), null, "más antiguo que el TTL");
  const alLimite = readSnapshot(storage, "page:b", NOW + SNAPSHOT_TTL_MS);
  assert.ok(alLimite && alLimite.fresh === true, "válida hasta 24 horas");
});

test("readSnapshot: sin entrada o con storage que falla devuelve null sin lanzar", () => {
  assert.equal(readSnapshot(fakeStorage(), "page:nada", NOW), null);
  assert.equal(readSnapshot(null, "page:a", NOW), null);
  const throwing = { getItem: () => { throw new Error("boom"); } };
  assert.equal(readSnapshot(throwing, "page:a", NOW), null);
});

test("writeSnapshot: no escribe si supera MAX_SNAPSHOT_BYTES y nunca lanza", () => {
  const storage = fakeStorage();
  const big = [product({ thumb: "x".repeat(MAX_SNAPSHOT_BYTES) })];
  assert.equal(writeSnapshot(storage, "page:big", big, NOW), false);
  assert.equal(storage.length, 0, "no escribió nada");
  assert.equal(writeSnapshot(null, "page:a", [], NOW), false);
  const throwing = { setItem: () => { throw new Error("quota"); }, getItem: () => null, removeItem: () => {}, key: () => null, length: 0 };
  assert.equal(writeSnapshot(throwing, "page:a", [product()], NOW), false, "cuota permanente: false, sin lanzar");
});

test("writeSnapshot: ante cuota elimina las entradas más antiguas con el prefijo y reintenta una vez", () => {
  const storage = fakeStorage({}, { maxEntries: 2 });
  assert.equal(writeSnapshot(storage, "page:vieja1", [product({ id: "v1" })], NOW - 3000), true);
  assert.equal(writeSnapshot(storage, "page:vieja2", [product({ id: "v2" })], NOW - 2000), true);
  assert.equal(writeSnapshot(storage, "page:nueva", [product({ id: "n" })], NOW), true, "reintenta tras podar");
  assert.equal(storage.getItem(`${PREFIX}page:vieja1`), null, "la más antigua salió");
  assert.ok(readSnapshot(storage, "page:nueva", NOW), "la nueva quedó guardada");
});

test("pruneSnapshots: conserva como máximo maxEntries (12 por defecto) y no toca otras claves", () => {
  const initial = { "otra.clave": "queda" };
  for (let i = 0; i < 15; i++) {
    initial[`${PREFIX}page:${i}`] = JSON.stringify({ v: 1, version: 1, savedAt: NOW - (15 - i) * 1000, data: [] });
  }
  const storage = fakeStorage(initial);
  assert.equal(pruneSnapshots(storage), 3, "quita el exceso");
  assert.equal(storage.length, 13, "quedan 12 instantáneas + la clave ajena");
  assert.equal(storage.getItem("otra.clave"), "queda");
  assert.equal(storage.getItem(`${PREFIX}page:0`), null);
  assert.ok(storage.getItem(`${PREFIX}page:14`), "la más reciente queda");
  assert.equal(pruneSnapshots(storage, 2), 10);
  assert.equal(pruneSnapshots(null), 0);
});

test("sameList: iguales y con distinto formato de fecha no hay diferencias", () => {
  const a = [product({ createdAt: { toMillis: () => 5000 }, updatedAt: { seconds: 9 } })];
  const b = [product({ createdAt: 5000, updatedAt: 9000 })];
  assert.equal(sameList(a, b), true);
  assert.equal(sameList([], []), true);
  assert.equal(sameList([product()], [toSnapshotProduct(product())]), true, "instantánea vs original");
});

test("sameList: detecta cambios de precio, availability, thumb, fecha e ids", () => {
  const base = [product()];
  assert.equal(sameList(base, [product({ price: 101 })]), false, "precio");
  assert.equal(sameList(base, [product({ availability: "vendido" })]), false, "availability");
  assert.equal(sameList(base, [product({ thumb: "otra" })]), false, "thumb");
  assert.equal(sameList(base, [product({ updatedAt: 777 })]), false, "updatedAt nuevo");
  assert.equal(sameList(base, [product({ createdAt: 999 })]), false, "createdAt");
  assert.equal(sameList(base, [product({ id: "p2" })]), false, "id distinto");
  assert.equal(sameList(base, [...base, product({ id: "p2" })]), false, "más productos");
  assert.equal(sameList(base, []), false, "menos productos");
  assert.equal(sameList(null, base), false);
  assert.equal(sameList(base, undefined), false);
});
