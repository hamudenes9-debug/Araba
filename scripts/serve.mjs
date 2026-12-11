import http from "http";
import fs from "fs";
import path from "path";
import zlib from "zlib";

/**
 * HOT DRİFT — geliştirme / canlı önizleme sunucusu.
 *
 * • "/" isteği: gömülü varlık içermeyen hafif index.html (varlıklar ./models/).
 * • "/hot-drift" veya "/html": tek dosya HOT_DRIFT.html (gömülü varlıklar).
 * • /models/*: optimize edilmiş 3D varlıklar (gzip'li, uzun süre önbelleklenir).
 */
const PORT = Number(process.env.PORT) || 5173;
const ROOT = process.cwd();
const INDEX_PATH = path.join(ROOT, "index.html");
const SINGLE_PATH = path.join(ROOT, "HOT_DRIFT.html");
const MODELS_DIR = path.join(ROOT, "public", "models");

const gzipCache = new Map();
function gzipOf(filePath) {
  const mtime = fs.statSync(filePath).mtimeMs;
  const cached = gzipCache.get(filePath);
  // mtime kontrolü: `npm run build` sonrası sunucuyu yeniden başlatmaya gerek yok
  if (cached && cached.mtime === mtime) return cached;
  const raw = fs.readFileSync(filePath);
  const gz = zlib.gzipSync(raw, { level: 6 });
  const entry = { raw, gz, mtime };
  gzipCache.set(filePath, entry);
  return entry;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".bin": "application/octet-stream",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendFile(req, res, filePath, { cache = false } = {}) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("404");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": cache ? "public, max-age=3600" : "no-cache",
  };
  const entry = gzipOf(filePath);
  if ((req.headers["accept-encoding"] || "").includes("gzip")) {
    headers["Content-Encoding"] = "gzip";
    headers["Content-Length"] = entry.gz.length;
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : entry.gz);
  } else {
    headers["Content-Length"] = entry.raw.length;
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : entry.raw);
  }
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS" });
    res.end();
    return;
  }

  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);

  if (urlPath === "/" || urlPath === "/index.html") {
    sendFile(req, res, INDEX_PATH);
    return;
  }
  // Portal önizlemesi (GitHub Pages açılış sayfası): /portal
  if (urlPath === "/portal" || urlPath === "/portal/" || urlPath.startsWith("/portal/")) {
    const rest = urlPath.replace(/^\/portal\/?/, "");
    const file = path.join(ROOT, "portal", rest || "index.html");
    if (file.startsWith(path.join(ROOT, "portal")) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      sendFile(req, res, file);
      return;
    }
    sendFile(req, res, path.join(ROOT, "portal", "index.html"));
    return;
  }
  if (urlPath === "/single" || urlPath === "/hot-drift" || urlPath === "/HOT_DRIFT.html") {
    sendFile(req, res, SINGLE_PATH);
    return;
  }
  if (urlPath === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (urlPath.startsWith("/models/")) {
    const safe = path.normalize(urlPath.replace("/models/", "")).replace(/^(\.\.[/\\])+/, "");
    const filePath = path.join(MODELS_DIR, safe);
    if (!filePath.startsWith(MODELS_DIR)) {
      res.writeHead(403);
      res.end("403");
      return;
    }
    sendFile(req, res, filePath, { cache: true });
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("404 — HOT DRİFT: / (hafif sürüm), /single (tek dosya), /models/* (varlıklar)");
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🔥 HOT DRİFT sunucusu http://0.0.0.0:${PORT} adresinde`);
  console.log("   /        → hafif index.html (varlıklar ./models/ altından, hızlı açılış)");
  console.log("   /single  → tek dosya HOT_DRIFT.html (gömülü varlıklar)");
});
