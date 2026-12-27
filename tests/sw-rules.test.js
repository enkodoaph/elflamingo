import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "https://elflamingo.example";

function loadSwRules() {
  const code = fs.readFileSync(path.join(ROOT, "public", "sw-rules.js"), "utf8");
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "sw-rules.js" });
  assert.ok(sandbox.SwRules, "sw-rules.js expone globalThis.SwRules");
  return sandbox.SwRules;
}

const SwRules = loadSwRules();
const classify = SwRules.classify ?? SwRules.classification ?? SwRules.strategyFor ?? SwRules.getStrategy;

test("expone shouldHandle y la clasificación de estrategia", () => {
  assert.equal(typeof SwRules.shouldHandle, "function");
  assert.equal(typeof classify, "function");
});

test("nunca intercepta los servicios externos excluidos", () => {
  for (const host of ["firestore.googleapis.com", "identitytoolkit.googleapis.com", "securetoken.googleapis.com"]) {
    const url = `https://${host}/v1/projects/elflamingo/databases/(default)/documents/products`;
    assert.equal(SwRules.shouldHandle(url, "GET", null, ORIGIN), false, host);
    assert.equal(classify(url, "GET", null, ORIGIN), null, host);
  }
});

test("nunca intercepta métodos distintos de GET", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"]) {
    assert.equal(SwRules.shouldHandle(`${ORIGIN}/js/app.js`, method, null, ORIGIN), false, method);
    assert.equal(classify(`${ORIGIN}/js/app.js`, method, null, ORIGIN), null, method);
  }
});

test("nunca intercepta peticiones con Authorization", () => {
  const url = `${ORIGIN}/js/app.js`;
  assert.equal(SwRules.shouldHandle(url, "GET", new Headers({ Authorization: "Bearer x" }), ORIGIN), false);
  assert.equal(SwRules.shouldHandle(url, "GET", { authorization: "Bearer x" }, ORIGIN), false);
  assert.equal(SwRules.shouldHandle(url, "GET", { Authorization: "Bearer x" }, ORIGIN), false);
  assert.equal(classify(url, "GET", { Authorization: "Bearer x" }, ORIGIN), null);
  // Tampoco en gstatic.
  const g = "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
  assert.equal(SwRules.shouldHandle(g, "GET", new Headers({ authorization: "Bearer x" }), ORIGIN), false);
});

test("gstatic firebasejs se clasifica cache-first", () => {
  const url = "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
  assert.equal(SwRules.shouldHandle(url, "GET", null, ORIGIN), true);
  assert.equal(classify(url, "GET", null, ORIGIN), "cache-first");
});

test("el mismo origen se clasifica stale-while-revalidate", () => {
  for (const url of [`${ORIGIN}/index.html`, `${ORIGIN}/`, `${ORIGIN}/js/app.js`, `${ORIGIN}/css/styles.css`]) {
    assert.equal(SwRules.shouldHandle(url, "GET", null, ORIGIN), true, url);
    assert.equal(classify(url, "GET", null, ORIGIN), "stale-while-revalidate", url);
  }
});

test("los orígenes desconocidos no se interceptan", () => {
  for (const url of ["https://example.com/app.js", "https://cdn-uicons.flaticon.com/4.0.0/x.css", "https://fonts.googleapis.com/css2?family=Inter"]) {
    assert.equal(SwRules.shouldHandle(url, "GET", null, ORIGIN), false, url);
    assert.equal(classify(url, "GET", null, ORIGIN), null, url);
  }
});

test(".gitignore no excluye sw.js ni el manifest", () => {
  const lines = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8")
    .split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  for (const bad of ["sw.js", "public/sw.js", "manifest.webmanifest", "public/manifest.webmanifest", "*.webmanifest", "public/", "public/*", "*.js"]) {
    assert.ok(!lines.includes(bad), `.gitignore no debe excluir ${bad}`);
  }
});
