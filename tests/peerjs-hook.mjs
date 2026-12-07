/**
 * Test yükleyicisi: "peerjs" import'unu tests/peerjs-mock.mjs'e yönlendirir.
 * Böylece online yarış testi gerçek WebRTC/sinyal sunucusuna çıkmadan çalışır.
 * Kullanım: node --import ./tests/peerjs-hook.mjs tests/online.test.mjs
 */
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";

const mockUrl = pathToFileURL(path.resolve(process.cwd(), "tests/peerjs-mock.mjs")).href;
register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === "peerjs") return { url: ${JSON.stringify(mockUrl)}, shortCircuit: true };
  return next(specifier, context);
}`)
);
