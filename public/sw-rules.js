/* RF-34: decisiones puras del service worker (script clásico, sin DOM ni Firebase).
 * Expone globalThis.SwRules para que sw.js lo cargue con importScripts y para
 * poder probarlo con node:vm desde tests/sw-rules.test.js. */
(function () {
  "use strict";

  var EXCLUDED_HOSTS = [
    "firestore.googleapis.com",
    "identitytoolkit.googleapis.com",
    "securetoken.googleapis.com",
  ];
  var GSTATIC_PREFIX = "https://www.gstatic.com/firebasejs/";
  var CACHE_FIRST = "cache-first";
  var STALE_WHILE_REVALIDATE = "stale-while-revalidate";

  function originOf(value) {
    var text = String(value == null ? "" : value);
    try {
      if (typeof URL === "function") return new URL(text).origin;
    } catch (e) {}
    var m = text.match(/^(https?:\/\/[^/]+)/i);
    return m ? m[1] : "";
  }

  function parseUrl(url, origin) {
    if (url && typeof url === "object" && typeof url.href === "string") return url;
    var text = String(url == null ? "" : url);
    try {
      if (typeof URL === "function") return new URL(text, origin || undefined);
    } catch (e) {
      return manualParse(text, origin);
    }
    return manualParse(text, origin);
  }

  function manualParse(text, origin) {
    var abs = text.match(/^(https?:\/\/[^/]+)(\/.*)?$/i);
    if (abs) {
      return { href: text, origin: abs[1], hostname: abs[1].split("://")[1].split(":")[0] };
    }
    if (origin) {
      var base = originOf(origin);
      if (base) {
        var path = text.charAt(0) === "/" ? text : "/" + text;
        return { href: base + path, origin: base, hostname: base.split("://")[1].split(":")[0] };
      }
    }
    return null;
  }

  function normalizeArgs(method, headers, origin) {
    var m = method;
    var h = headers;
    var o = origin;
    // Formas admitidas: (url, origin), (url, { method, headers, origin }) y
    // la completa (url, method, headers, origin).
    if (m && typeof m === "object" && !isHeadersLike(m) && !(m instanceof Map) && !Array.isArray(m)) {
      var opts = m;
      o = opts.origin || o;
      h = opts.headers;
      m = opts.method;
    } else if (typeof m === "string" && /^https?:\/\//i.test(m) && h === undefined && o === undefined) {
      o = m;
      m = undefined;
    }
    if (h === undefined && o && typeof o === "object" && !isHeadersLike(o) && !(o instanceof Map) && !Array.isArray(o)) {
      var opts2 = o;
      h = opts2.headers;
      o = opts2.origin;
    }
    return { method: m, headers: h, origin: o };
  }

  function isHeadersLike(v) {
    return v && typeof v === "object" && typeof v.get === "function" && typeof v.has === "function";
  }

  function hasAuthorization(headers) {
    if (!headers) return false;
    try {
      if (isHeadersLike(headers)) {
        var value = headers.get("authorization");
        if (value !== null && value !== undefined) return true;
        return Boolean(headers.has && headers.has("authorization"));
      }
      if (headers instanceof Map) {
        for (var key of headers.keys()) {
          if (String(key).toLowerCase() === "authorization") return true;
        }
        return false;
      }
      if (Array.isArray(headers)) {
        return headers.some(function (pair) {
          return Array.isArray(pair) && String(pair[0]).toLowerCase() === "authorization";
        });
      }
      if (typeof headers === "object") {
        return Object.keys(headers).some(function (k) {
          return k.toLowerCase() === "authorization";
        });
      }
    } catch (e) {
      return false;
    }
    return false;
  }

  function shouldHandle(url, method, headers, origin) {
    var args = normalizeArgs(method, headers, origin);
    var verb = args.method ? String(args.method).toUpperCase() : "GET";
    if (verb !== "GET") return false;
    if (hasAuthorization(args.headers)) return false;

    var parsed = parseUrl(url, args.origin);
    if (!parsed) {
      // Ruta relativa sin origen conocido: se trata como mismo origen.
      return true;
    }
    var host = String(parsed.hostname || "").toLowerCase();
    if (EXCLUDED_HOSTS.indexOf(host) !== -1) return false;

    var href = String(parsed.href || "");
    if (href.indexOf(GSTATIC_PREFIX) === 0) return true;

    if (args.origin) {
      var expected = originOf(args.origin);
      return Boolean(expected) && parsed.origin === expected;
    }
    return false;
  }

  function classify(url, method, headers, origin) {
    if (!shouldHandle(url, method, headers, origin)) return null;
    var args = normalizeArgs(method, headers, origin);
    var parsed = parseUrl(url, args.origin);
    var href = parsed ? String(parsed.href || "") : String(url == null ? "" : url);
    if (href.indexOf(GSTATIC_PREFIX) === 0) return CACHE_FIRST;
    return STALE_WHILE_REVALIDATE;
  }

  globalThis.SwRules = {
    EXCLUDED_HOSTS: EXCLUDED_HOSTS,
    GSTATIC_PREFIX: GSTATIC_PREFIX,
    CACHE_FIRST: CACHE_FIRST,
    STALE_WHILE_REVALIDATE: STALE_WHILE_REVALIDATE,
    shouldHandle: shouldHandle,
    shouldIntercept: shouldHandle,
    classify: classify,
    classification: classify,
    strategyFor: classify,
    getStrategy: classify,
  };
})();
