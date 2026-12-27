# ADR 0016: instantáneas locales solo con datos públicos, válidas 24 horas y revalidadas en segundo plano

**Estado**: aceptada

## Contexto
En visitas repetidas el catálogo esperaba a Firestore antes de pintar nada, aunque el visitante ya había visto la misma lista minutos antes. Hace falta pintar al instante sin servidor propio (plan Spark) y sin guardar en el navegador nada que no sea ya público.

## Decisión
- **Qué se guarda** (`snapshot-cache.js`, puro, sin DOM ni Firebase): en `localStorage` con claves `elflamingo.snap.v1:<clave>` (catálogos y primera página de cada catálogo) se guarda una envoltura `{ v: 1, version: 1, savedAt, data }`. De cada producto solo se guardan campos públicos (`id`, `name`, `description`, `price`, `availability`, `fulfillment`, `thumb`, `photoCount`, `catalogId`, `createdAt` en milisegundos, convertido desde `toMillis`, `seconds` o número). `toSnapshotProduct` descarta cualquier otro campo.
- **Por qué solo datos públicos**: el navegador del visitante es compartido y manipulable; guardar ahí costos, existencias, ventas, apartados o datos del admin filtraría justo lo que `products_private` y las reglas protegen (RF-06, RF-17, RF-25, RF-29). Como la instantánea solo contiene lo que cualquier visitante ya puede leer de `products`, no amplía la superficie pública. La garantía está en el código que recorta los campos antes de escribir (y al leer), no en confiar en quien llama.
- **Política de 24 horas**: `SNAPSHOT_TTL_MS = 86400000`. Una instantánea más antigua —o con JSON roto o versión distinta de `SNAPSHOT_VERSION = 1`— se ignora (`readSnapshot` devuelve `null`) y la app carga como hoy. El límite evita que una lista obsoleta se sirva indefinidamente si el visitante no vuelve en un día.
- **Revalidación**: al pintar la instantánea se lanza la carga real en segundo plano. Al llegar, `sameList` compara por `id`, `availability`, `price`, `updatedAt`/`createdAt` y `thumb`: si no hay cambios no se re-pinta (sin parpadeo ni saltos); si los hay se re-pinta conservando el scroll y se guarda la instantánea nueva. Mientras no llega la lista nueva, el cursor de paginación no existe y «Ver más productos» está deshabilitado.
- **Fallo de almacenamiento**: `writeSnapshot` nunca lanza; si la instantánea supera `MAX_SNAPSHOT_BYTES = 600000` no escribe, y si el storage lanza por cuota elimina las entradas más antiguas con el prefijo y reintenta una vez. `pruneSnapshots` conserva como máximo 12 entradas. Si todo falla, la app funciona igual que sin caché.

## Consecuencias
- La primera visita es como hoy; las repetidas pintan al instante y se actualizan en segundo plano.
- Un cambio que solo toque un campo no comparado por `sameList` (p. ej. el nombre sin cambiar `updatedAt`) puede no repintar hasta la siguiente carga real completa; a cambio se evita el parpadeo en cada visita.
- El detalle puede pintar al instante desde la lista en memoria o la instantánea (nombre, precio, descripción y miniatura) mientras `getProduct` —producto y fotos en paralelo— reemplaza la galería sin bloquear.
