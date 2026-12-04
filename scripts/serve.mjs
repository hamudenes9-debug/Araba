import http from "http";
import fs from "fs";
import path from "path";
import zlib from "zlib";

const PORT = Number(process.env.PORT) || 5173;
const HTML_PATH = path.join(process.cwd(), "HOT_DRIFT.html");

console.log("Preparing HOT DRİFT single-HTML memory cache...");
const rawHtml = fs.readFileSync(HTML_PATH);
const gzHtml = zlib.gzipSync(rawHtml, { level: 6 });
console.log(
  `Cached HOT_DRIFT.html: ${(rawHtml.length / 1e6).toFixed(2)} MB raw, ${(gzHtml.length / 1e6).toFixed(2)} MB gzipped`
);

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    });
    res.end();
    return;
  }

  const urlPath = (req.url || "/").split("?")[0];
  if (urlPath === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }

  const acceptEnc = req.headers["accept-encoding"] || "";
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-cache",
  };

  if (acceptEnc.includes("gzip")) {
    headers["Content-Encoding"] = "gzip";
    headers["Content-Length"] = gzHtml.length;
    res.writeHead(200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(gzHtml);
  } else {
    headers["Content-Length"] = rawHtml.length;
    res.writeHead(200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(rawHtml);
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🔥 HOT DRİFT single-HTML server listening on http://0.0.0.0:${PORT}`);
});
