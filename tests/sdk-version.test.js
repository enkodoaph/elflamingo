import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = fs.readFileSync(path.join(ROOT, "public", "js", "config.js"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");

const versionMatch = config.match(/SDK_VERSION\s*=\s*"([^"]+)"/);
const SDK_VERSION = versionMatch?.[1];

test("config.js define SDK_VERSION", () => {
  assert.ok(SDK_VERSION, "SDK_VERSION en config.js");
});

test("RF-33: los modulepreload de index.html usan exactamente SDK_VERSION", () => {
  const preloads = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(
    [...preloads].sort(),
    ["firebase-app.js", "firebase-auth.js", "firebase-firestore.js"]
      .map((f) => `https://www.gstatic.com/firebasejs/${SDK_VERSION}/${f}`).sort(),
    "firebase-app/auth/firestore precargados con la versión de config.js",
  );
});

test("RF-33: ninguna URL de Firebase en index.html usa otra versión", () => {
  const urls = [...html.matchAll(/https:\/\/www\.gstatic\.com\/firebasejs\/([^"/]+)\//g)].map((m) => m[1]);
  assert.ok(urls.length >= 3, "hay URLs de gstatic");
  for (const v of urls) assert.equal(v, SDK_VERSION, `versión ${v} == SDK_VERSION`);
});

test("RF-33: index.html prec conecta con gstatic, firestore y flaticon", () => {
  assert.match(html, /<link rel="preconnect" href="https:\/\/www\.gstatic\.com" crossorigin>/, "gstatic con crossorigin");
  assert.match(html, /<link rel="preconnect" href="https:\/\/firestore\.googleapis\.com">/, "firestore.googleapis.com");
  assert.match(html, /<link rel="preconnect" href="https:\/\/cdn-uicons\.flaticon\.com">/, "cdn-uicons.flaticon.com");
});
