/**
 * ONLINE arayüz testi (jsdom): menüde ONLINE butonu, lobi ekranı, geri sayım
 * katmanı, yarış HUD'ı ve sonuç ekranı DOM'da doğru bağlanmış mı?
 * Ağ çağrılmaz (PeerJS yalnızca butonla kurulur).
 */
import { JSDOM } from "jsdom";
import fs from "fs";
import path from "path";

let fail = 0, pass = 0;
const check = (ok, label, extra = "") => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
};

const tpl = fs.readFileSync(path.join("src", "template.html"), "utf8");
const css = fs.readFileSync(path.join("src", "style.css"), "utf8");
const dom = new JSDOM(tpl.replace("<!-- INLINE_CSS -->", "").replace("<!-- EMBEDDED_ASSETS -->", "").replace("<!-- INLINE_JS -->", ""), {
  url: "http://localhost/", pretendToBeVisual: true,
});
const doc = dom.window.document;

const IDS = [
  "btn-online", "online-modal", "online-status", "online-status-dot", "online-hint",
  "online-room-chip", "online-room-code", "online-entry", "online-lobby",
  "online-name", "online-code", "online-players", "btn-host", "btn-quick", "btn-join",
  "btn-online-cancel-search", "btn-ready", "btn-start-race", "btn-online-leave",
  "online-countdown", "online-countdown-num", "online-countdown-sub",
  "online-race-hud", "online-time", "online-race-standings",
  "online-results", "online-results-list", "online-results-title", "btn-online-results-close",
  "btn-online-close",
];
const missing = IDS.filter((id) => !doc.getElementById(id));
check(missing.length === 0, "Tüm online DOM öğeleri var", missing.join(", "));

// Menüde ONLINE butonu mağaza butonundan önce
const menu = doc.querySelector(".menu-main-actions");
const order = [...menu.querySelectorAll("button")].map((b) => b.id);
check(order.indexOf("btn-online") >= 0, "Ana menüde ONLINE butonu", order.join(" → "));

// Başlangıçta hepsi gizli
for (const id of ["online-modal", "online-countdown", "online-race-hud", "online-results"]) {
  check(doc.getElementById(id).classList.contains("hidden"), `${id} başlangıçta gizli`);
}

// CSS sınıfları tanımlı mı (stilsiz ekran kalmasın)
const needClasses = [".online-overlay", ".online-card", ".online-btn.primary", ".online-countdown-num", ".online-race-hud", ".orh-list", ".online-results-list", ".menu-big-btn.online-btn"];
const missingCss = needClasses.filter((c) => !css.includes(c));
check(missingCss.length === 0, "Online CSS sınıfları tanımlı", missingCss.join(", "));

// Metinler
check(/ONLINE/.test(doc.getElementById("btn-online").textContent), "Buton metni ONLINE");
check(/RASTGELE/.test(doc.getElementById("btn-quick").textContent), "Rastgele eşleşme butonu var");
check(/ODA KODU/.test(doc.getElementById("online-code").placeholder || ""), "Oda kodu alanı var");

// script.js referanslarıyla eşleşme (main.js'de kullanılan her id template'te var mı)
const mainSrc = fs.readFileSync(path.join("src", "main.js"), "utf8");
const used = [...mainSrc.matchAll(/getElementById\("(online-[a-z-]+|btn-(?:host|quick|join|ready|start-race|online[a-z-]*))"\)/g)].map((m) => m[1]);
const unused = [...new Set(used)].filter((id) => !doc.getElementById(id));
check(unused.length === 0, "main.js'in kullandığı her online kimliği template'te var", unused.join(", "));

console.log(`\n${pass} kontrol geçti, ${fail} başarısız.`);
process.exit(fail ? 1 : 0);
