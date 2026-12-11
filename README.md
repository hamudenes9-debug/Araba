# 🔥 HOT DRİFT

Three.js ile yazılmış, **tek HTML dosyasında** çalışan 3D drift oyunu.
Cougar Circuit pisti, **15 efsane araç**, dokunmatik + klavye kontrolü,
**ana menü (Araba · Oyun · Mağaza)**, **para/kod destekli mağaza** ve
**online yarış** (oda kur / kodla katıl / rastgele eşleş, 90 sn drift sprinti),
**TAKIL modu** (serbest sürüş + sohbet), **gündüz/gece döngüsü**, **farlar**,
**korna**, **haritada diğer oyuncular** ve **her araçta renk değiştirme**.
itch.io HTML5 gömülmeleriyle uyumludur.

> **Tek dosya sürümü:** [`HOT_DRIFT.html`](./HOT_DRIFT.html) — indir, çift tıkla, oyna.
> İnternet, sunucu veya kurulum gerekmez.

---

## 🚀 Hızlı başlangıç

| Ne yapmak istiyorsun? | Komut / dosya |
| --- | --- |
| Oyunu oynamak | `HOT_DRIFT.html` dosyasını tarayıcıda aç |
| Geliştirme sunucusu | `npm install && npm run dev` → http://localhost:5173 |
| Tek dosyayı yeniden üretmek | `npm run build` |
| Modelleri yeniden optimize etmek | `npm run optimize-models` |
| Tüm testleri çalıştırmak | `npm test` |
| Sadece online testleri | `npm run test:online` |

Geliştirme sunucusu iki sürüm sunar:

- `/` → **hafif sürüm** (`index.html`): 3D varlıklar `./models/` altından ayrı ayrı
  indirilir. Hızlı açılış, tarayıcı önbelleği dostu. Canlı önizlemede bunu kullan.
- `/single` → **tek dosya sürümü** (`HOT_DRIFT.html`): her şey gömülü, 12.8 MB.

---

## 🎮 Kontroller

### PC Modu
| Tuş | İşlev |
| --- | --- |
| `W A S D` / oklar | Gaz · fren · direksiyon |
| `SPACE` | El freni (drift) |
| `SHIFT` | Nitro |
| **`E`** | **Garaj** (menüdeyken sahip olduğun araçları değiştirir) |
| **`M`** | **Mağaza** (araç satın al · promo kodu gir) |
| `1`–`9`, `0` | Doğrudan araç seçimi (yalnızca sahip oldukların) |
| `Q` | Kolay drift asistanı aç/kapa |
| **`F`** | **Farlar** aç/kapat (hava kararınca kendiliğinden yanar) |
| **`H`** | **Korna** — basılı tut (odadaki diğer oyuncular duyar) |
| **`T`** | **Sohbet** — haritanın yanındaki panele yaz |
| `C` | Kamera modu · `R` yola dön · `V` ses · `ESC` ana menü |

### Mobil Modu
Ekranın altında dokunmatik gaz/fren pedalları, kaydırmalı direksiyon pedi ve
el freni düğmesi bulunur. Sağ üstteki garaj düğmesiyle araç değiştirilir.

---

## 🎮 Oyun Portalı (tüm oyunlar tek adreste)

`portal/` klasörü açılış sayfasıdır: gerçek 3D render kapak, oyun kartları,
özellik şeridi, renk bandı. Koyu tema, paralaks, klavye gezinmesi, mobil uyumlu.

| Adres | İçerik |
| --- | --- |
| `/Araba/` | Portal (yayında) |
| `/Araba/HOT_DRIFT/` | HOT DRİFT oyunu |
| `/Osmgo/` | OSM GO (ayrı repo) |

```bash
npm run art:portal      # kapak görselini yeniden render et
npm run deploy:home     # portalı Home reposuna yayınla
```

Kapak görseli `scripts/render_portal_art.mjs` ile üretilir (kendi rasterleştiricimiz;
gece atmosferi, ıslak asfalt yansıması, bloom). Yeni oyun eklemek için
`portal/index.html` içindeki `.games` bölümüne bir `<a class="card">` eklemek yeterli.

## 💡 Farlar · 🎨 Renk · 📣 Korna · 💬 Sohbet

| Özellik | Nasıl çalışır |
| --- | --- |
| **Farlar** | `F` ile aç/kapat. Ön tamponda iki far gözü, yolu aydınlatan huzme konisi ve gerçek `SpotLight`. Gündüz hiç yanmaz, akşam/gece **otomatik** devreye girer (gölge üretmez → mobilde 60 FPS). |
| **Renk değiştirme** | `E` → garaj → **🎨 renk seçici**. Artık **15 aracın hepsinde** çalışır: gövde malzemesi modele göre otomatik bulunur (`src/game/CarPaint.js`). 14 hazır renk + `↺` orijinal + **serbest renk seçici** (istediğin ton). Dokulu boyalarda (R34 şeritleri, Veilside deseni) desen korunur, renk tonlanır. Seçilen renk **online odadaki diğer oyunculara da** yansır. |
| **Korna** | `H` basılı tut veya 📣 düğmesi. Çift tonlu (415 + 523 Hz) korna sesi; odadaki diğer oyuncular mesafeye göre kısılan sesle duyar, aracın üstünde işaret belirir. |
| **Sohbet** | Haritanın hemen yanında canlı sohbet paneli — oyun sürerken görünür. `T` ile açıp yaz, `Enter` ile gönder, `–` ile küçült. Mobil için hızlı mesaj düğmeleri (Selam 👋 / Drift? 🔥 / Korna 📣 / GG 🏁). Tek başınayken de çalışır. |
| **Haritada birbirimiz** | Minimap'te diğer oyuncular **mor nokta + isim kısaltması** olarak çizilir, sol üstte "● N OYUNCU" sayacı görünür. |

---

## 🏎️ Araçlar (15)

1. **Nissan Skyline GT-R R34** — Brian'ın Fast & Furious R34'ü
2. **2006 APR Lancer Evolution IX GSR** — Tokyo Drift (Sean)
3. **1997 VeilSide Fortune Mazda RX-7 FD** — Tokyo Drift (Han)
4. **Toyota Supra MK4** — F&F Edition
5. **1993 Tofaş Doğan SLX Exclusive**
6. **2021 BMW M4 Coupé Competition**
7. **Nissan Silvia S15 Drift**
8. **Nissan 240SX (S13) Pro**
9. **Nissan Silvia S14 Kouki**
10. **2009 BMW M3 GT2 #92**
11. **Toyota AE86 Trueno** — gerçek GLB: Hachi-Roku Trueno
12. **Nissan R35 PRO Drift** — gerçek GLB: AIMGAIN GT-R R35
13. **Dodge Challenger SRT Hellcat** — gerçek GLB: SRT Super Stock
14. **Honda Civic Si** — gerçek GLB: Honda Civic Si
15. **Honda Civic EK Coupe** — 1996 Civic HX, 520 bin üçgenden süzülmüş tam detaylı model

> **3D modeli olmayan araç yok.** Katalogdaki 14 aracın tamamı riglenmiş gerçek
> GLB ile yüklenir; prosedürel gövdeyle çizilen araç kalmadı (BMW M2 Widebody
> modeli olmadığı için katalogdan silindi).

Her araç kendi fizik profiline (güç, ağırlık, direksiyon açısı, drift kolaylığı),
motor sesine ve tekerlek rigine (`Steer_FL/FR`, `Spin_FL/FR/RL/RR`) sahiptir.

**Gerçek 3D modeller:** 14 aracın 14'ü gerçek GLB'dir. AE86, R35 PRO, Challenger ve
Civic modelleri Sketchfab'dan indirilip `scripts/build_sketchfab_cars.mjs` ile
oyuna hazırlanır: ham model tek bir düğüm altında yüzlerce parça ve **tekerlek
düğümü olmadan** gelir; script tekerlekleri geometriden bulur (tohum üçgenler →
4 çeyrek küme), pivotlarını hesaplar, `Steer_*/Spin_*` rigini kurar, ölçeği gerçek
araba boyuna çeker, dokuları küçültür ve geometriyi sadeleştirir. Model tekerlekleri
ayrı düğüm olarak getiriyorsa (`Wheel1..4` gibi) pivot doğrudan o düğümden alınır.

### 💰 Ana menü, mağaza, para ve promo kodu

Oyun **ana menü** ile açılır ve üç buton vardır:

| Buton | Ne yapar |
| --- | --- |
| **🚗 ARABA** | Garajı açar: sahip olduklarını seçer, kilitli araçları fiyatıyla gösterir |
| **🏁 OYUN** | Pisti başlatır (seçili modda) |
| **🏪 MAĞAZA** | Araç satın alma + promo kodu ekranı |

Cihazına göre mod (💻 PC / 📱 MOBİL) otomatik önerilir; çiplerden değiştirilir ve
OYUN seçili modda başlar. Mağaza ayrıca oyun içinde `M`, garaj `E` tuşuyla açılır.

| Araç | Sınıf | Fiyat |
| --- | --- | --- |
| Tofaş Doğan SLX | 🎁 BAŞLANGIÇ | **Hediye (başlangıç aracı)** |
| Nissan 240SX (S13) | 🇯🇵 JDM | 420.000 ₺ |
| Nissan Silvia S14 Kouki | 🇯🇵 JDM | 520.000 ₺ |
| Nissan Silvia S15 | 🇯🇵 JDM | 640.000 ₺ |
| BMW M4 Competition | 🇩🇪 ALMAN | 950.000 ₺ |
| Mitsubishi Evo IX APR | 🇯🇵 JDM | 1.750.000 ₺ |
| Toyota Supra MK4 | 👑 EFSANE | 2.200.000 ₺ |
| VeilSide Mazda RX-7 | 👑 EFSANE | 2.600.000 ₺ |
| BMW M3 GT2 #92 | 🏁 GT2 | 3.100.000 ₺ |
| Nissan Skyline GT-R R34 | 👑 EFSANE | 4.200.000 ₺ |
| Toyota AE-86 Drift (Sketchfab) | 🇯🇵 JDM | 780.000 ₺ |
| Toyota AE86 Trueno (gerçek GLB) | 🇯🇵 JDM | 780.000 ₺ |
| Nissan R35 PRO Drift (gerçek GLB) | 👑 EFSANE | 5.800.000 ₺ |
| Dodge Challenger SRT Hellcat (gerçek GLB) | 🇺🇸 MUSCLE | 4.600.000 ₺ |
| Honda Civic Si (gerçek GLB) | 🇯🇵 JDM | 620.000 ₺ |
| Honda Civic EK Coupe (gerçek GLB) | 🇯🇵 JDM | 980.000 ₺ |

- **Para kazanma:** drift puanı 1:1 ₺ olarak cüzdana yazılır (her 5.000 ₺'de bir diske kaydedilir).
- **Başlangıç:** 15.000 ₺ + hediye Doğan SLX.
- **Promo kodu:** iki kod var, her biri **yalnızca bir kez** kullanılabilir
  (büyük/küçük harf ve boşluk duyarsız, mağazada kod örneği gösterilmez):
  - `HOT` → **10.000.000 ₺**
  - `ALL` → **100.000.000 ₺**
- Paylaşılabilir link: `HOT_DRIFT.html?code=HOT` (mağazayı kod ön dolu açar).
- **Kalıcılık:** para, sahip olunan araçlar, aktif araç ve kullanılmış kodlar
  `localStorage` (`hot_drift_save_v1`) altında saklanır. Depolama kapalıysa (gizli
  sekme / kısıtlı iframe) oyun bellekte çalışmaya devam eder, çökmez.
- Kilitli araçlar garajda 🔒 ve fiyatıyla görünür; seçilmek istendiğinde oyun
  mağazaya yönlendirir.
Drift mekaniği bilinçli olarak **affedici**: el freni + direksiyon ile araç hızla
yanlar, bırakınca kendini toparlar.

---

## 🅿️ TAKIL modu (serbest sürüş + sohbet)

Yarış yok, baskı yok. Ana menüde **🅿️ TAKIL** → pistte serbestçe gez.

| Buton | Ne yapar |
| --- | --- |
| **🅿️ TAKILMAYA BAŞLA** | Tek başına serbest sürüşe çıkar |
| **🤝 BULUŞMA AÇ** | 5 karakterlik buluşma kodu üretir, arkadaşlarınla aynı pistte takılırsın |
| **KATIL →** | Arkadaşının buluşma kodunu gir, onun pistine katıl |

**Sohbet** paneli her zaman açık: mesaj yaz, `Enter` veya `GÖNDER`. Kendi
mesajların **mor**, arkadaşlarınınki **camgöbeği** görünür, saat damgası düşer.
Sohbet P2P gider (PeerJS), sunucuda hiçbir şey saklanmaz; `temizle` ile
temizlenir. Takıl modunda **geri sayım, süre, skor yoktur** — sadece sürüş.

## ⚡ Performans: chunk sistemi ve otomatik kalite

Dünya sabit karelere (**chunk**, 60×60 m) bölünür ve her karede sadece
oyuncunun çevresindeki kareler çizilir:

| Mesafe | Ne olur |
| --- | --- |
| **0 – 110 m** | Tam detay: gölge açık, küçük parçalar görünür |
| **110 – 200 m** | Düşük detay: küçük parçalar **ve gölge** kapalı (gölge haritası ikinci geçiş yapmaz) |
| **> 200 m** | Hiç çizilmez (`visible = false` → çizim çağrısı yok) |

Konum kontrolü saniyede 6 kez yapılır (kare başına değil), LOD sadece kare
değiştiğinde uygulanır — ölçülen maliyet **~0.05 ms**. Oyuncu bir kareden
çıktığında o karenin **lastik izleri temizlenir** (en fazla 1.2 sn'de bir —
sık temizlik kare atlaması yapıyordu), böylece GPU'da parça birikmez.

> **Önemli:** Pist gövdesi (yol, zemin, duvarlar — 40 m'den büyük her mesh)
> **pinned** işaretlidir ve **hiçbir koşulda gizlenmez**; mesafe culling'i
> yalnızca dekor parçalarına uygulanır. Böylece harita hangi noktada olursanız
> olun görünür kalır (28 noktalık ızgara taramasıyla test edilir).

**Otomatik kalite:** FPS 2 saniye boyunca 40'ın altında kalırsa oyun kendini
kademeli hafifletir — ① piksel oranı 1×, ② gölgeler kapalı, ③ dar görüş
(110 m). Ekranda `⚡ KALİTE DÜŞÜRÜLDÜ` bildirimi çıkar. Mobil cihazlarda
başlangıçta zaten daha düşük bütçe kullanılır (piksel 1.5×, gölge 1024²).

## 🌗 Gündüz / gece döngüsü

Oyun içi saat kendiliğinden akar: **tam tur 4 dakika** (gece → şafak → gündüz →
akşam → gece). Gökyüzü degradesi, sis, güneş/ay ışığı, gölge ve ekran parlaklığı
saatinize göre gerçek zamanlı değişir.

Sağ üstteki rozet güncel saati (`07:14`), günün bölümünü (`ŞAFAK · GÜNDÜZ ·
AKŞAM · GECE`) ve 🌙/☀️/🌅/🌇 simgesini gösterir. Yanındaki **⏸** düğmesi
döngüyü duraklatır (**▶** ile sürer) — isterseniz gündüzü ya da geceyi
sabitleyebilirsiniz.

## 🌐 Online yarış

Aynı ağda olmasanız da oynayabilirsiniz: oyun **PeerJS** (WebRTC) kullanıyor,
gerçek trafik oyuncular arasında **doğrudan (P2P)** akıyor, arada oyun sunucusu yok.

| Akış | Ne yapılır |
| --- | --- |
| **Oda kur** | `🌐 ONLINE` → `🏁 ODA KUR` → 5 karakterlik oda kodu çıkar, arkadaşına yolla |
| **Kodla katıl** | `🌐 ONLINE` → kodu yaz → `KATIL →` |
| **Rastgele** | `🎲 RASTGELE KATIL` → 8 oda adayı sırayla denenir, kimse yoksa senin odan açılır |

Lobide **aracını seçebilirsin** (sahip olduğun araçlar seçilebilir, kilitliler
garajı işaret eder), `✓ HAZIRIM` ile hazır olursun, oda sahibi `🏁 YARIŞI BAŞLAT`
der. **3 → 2 → 1 → GO!** geri sayımından sonra 90 saniyelik drift sprinti başlar;
ekranda kalan süre ve canlı sıralama görünür, süre bitince **sonuç ekranı** açılır.
Sıralama: **drift skoru → en iyi seri → bitiş zamanı**. En fazla 8 oyuncu.

> **Not:** Sinyal için PeerJS'in ücretsiz bulut sunucusu, NAT arkasındaki ağlar
> için TURN rölesi kullanılır. Odalar `hotdrift-v8-{rol}-{KOD}` kimlikleriyle
> açılır; oyun sunucuda hiçbir veri tutmaz.

## 🧱 Mimari

```
src/
  main.js                    Oyun döngüsü, sahne, kamera, HUD, menü, garaj
  assets/assetLoader.js      Dayanıklı varlık yükleyici (gömülü + ağ + zaman aşımı)
  physics/DriftPhysics.js    Drift fiziği (affedici ayarlar, nitro, vites)
  physics/TrackCollider.js   Pist çarpışma/kot kodlayıcısı
  vfx/DriftVFX.js            Lastik dumanı, iz kaydı
  audio/SoundEngine.js       WebAudio motor/patlama sesleri
  game/Economy.js            Cüzdan, araç sahipliği, promo kodları, localStorage kaydı
  data/carsCatalog.js        13 aracın spesifikasyonları (fiyat, sınıf, fizik)
  game/ProceduralCar.js      GLB'si olmayan araçlar için prosedürel gövdeler
  template.html / style.css  Tek dosya HTML iskeleti ve UI

scripts/
  build_assets.py …          Kaynak .usdz/.zip dosyalarından GLB üretimi
  optimize_models.mjs        Mesh sadeleştirme + doku normalizasyonu + niceleme
  build_single_html.mjs      Vite bundle + gzip/base64 gömme → HOT_DRIFT.html
  serve.mjs                  Geliştirme/önizleme sunucusu
  verify_build.mjs           Üretilen dosyaların doğrulanması
  render_compare.mjs         Orijinal/optimize model görsel karşılaştırma (QA)

tests/
  geometry.test.mjs          Boyut + rig doğrulaması (15 araç)
  gameplay.test.mjs          Fizik/drift davranışı (15 araç)
  shop.test.mjs              Ekonomi + menü/mağaza DOM + uçtan uca kod/satın alma
  online.test.mjs            Oda kur/katıl/rastgele, hazır, geri sayım, sıralama (mock PeerJS)
  ui-online.test.mjs         Online DOM/CSS/kablolama kontrolü
  e2e-online.test.mjs        İki gerçek oyun penceresi: oda → katıl → araç → geri sayım → yarış
  e2e-cruise.test.mjs        Takıl modu + sohbet (iki pencere) + gündüz/gece + chunk/kalite
  features.test.mjs          Far · renk · korna · sohbet · minimap (49 kontrol)
  e2e-social.test.mjs        İki pencere: minimap, korna, renk senkronu (21 kontrol)
  boot.test.mjs              Yükleme akışı: mutlu yol, bozuk GLB, eski tarayıcı, offline
  shipped.test.mjs           Dağıtılan dosyaların duman testi
```

---

## 🛠️ "Yükleme ekranında takılı kalma" hatası nasıl çözüldü?

Önceki sürüm (v1.2.0) 47.7 MB'lık tek dosyaydı ve tarayıcıya **önce 47 MB'lık
gömülü varlık metnini, sonra oyun kodunu** veriyordu. Yükleme ekranı boyanıyor,
ardından onlarca megabaytlık DOM metni ayrıştırılırken oyun motoru hiç
başlamıyordu. Yavaş bağlantılarda veya önizleme proxy'sinde istek zaman aşımına
uğruyor, ekran sonsuza kadar "takılı" kalıyordu.

Yapılan düzeltmeler:

| # | Düzeltme | Etki |
| --- | --- | --- |
| 1 | **JS bundle'ı gömülü varlıklardan ÖNCE** yükleniyor | Oyun motoru ilk karede başlar, ilerleme çubuğu canlı çalışır |
| 2 | **Model optimizasyonu** (mesh sadeleştirme, 16-bit niceleme, doku normalizasyonu) | 47.7 MB → **12.8 MB** (gzip 9.2 MB) |
| 3 | **Zaman aşımlı + tekrar denemeli yükleyici** | Hiçbir varlık isteği sonsuza kadar beklemez |
| 4 | **Sağlam mod** (`?safe=1`) | Gölge/IBL/kaplama kapatılır, oyun her hâlükârda açılır |
| 5 | **Yedek model/pist** | Bozuk GLB olsa bile oyun açılır, kilitlenmez |
| 6 | **Palet/grayscale PNG → sRGB JPEG/PNG** dönüşümü | `mimeType` uyuşmazlığı ve `createImageBitmap` hataları ortadan kalkar |
| 7 | **Canlı ilerleme + süre sayacı + çıkış butonları** | 12 sn sonra "Tekrar Dene / Hızlı Başlat" görünür |
| 8 | **WebGL yoksa zarif hata** | Donmuş ekran yerine açıklama + çalışan butonlar |

Bu davranışların hepsi `tests/boot.test.mjs` ve `tests/shipped.test.mjs`
tarafından otomatik doğrulanır.

---

## 📦 Sürüm geçmişi

- **v1.12.0** — **Farlar, her araçta renk değiştirme, korna, harita yanı sohbet
  ve minimap'te diğer oyuncular.**
  Farlar `F` ile açılıp kapanıyor, akşam/gece otomatik yanıyor (far gözü +
  huzme + `SpotLight`, gölge yok). Renk seçici eskiden yalnızca 6 araçta
  çalışıyordu ve iki araçta yanlış malzemeyi boyuyordu; yeni `src/game/CarPaint.js`
  gövdeyi modelden buluyor → **15/15 araç** boyanıyor, 14 hazır renk + serbest
  renk seçici, doku deseni korunuyor. Korna (`H`) çift tonlu ve **ağ üzerinden
  yayınlanıyor** (uzaktaki oyuncular duyuyor). Sohbet artık haritanın yanında
  kalıcı bir panel; `T` ile yazılıyor, hızlı mesaj düğmeleri var. Minimap'te
  diğer oyuncular mor nokta + isimle çiziliyor. Araç rengi konum paketine
  eklendi (`paint`), böylece karşı taraf da doğru rengi görüyor.
  Yeni testler: `tests/features.test.mjs` (49 kontrol), `tests/e2e-social.test.mjs`
  (21 kontrol — iki pencere: minimap, korna, renk senkronu, sohbet).
- **v1.11.0** — **Honda Civic EK Coupe** eklendi (kullanıcının GitHub'a yüklediği
  `civic_honda_2004 (1).glb`). Ham model 9.2 m'lik görünmez bir gölge düzlemi
  yüzünden 2 kat küçük ölçekleniyordu; ölçü artık yalnızca gerçek araç
  gövdelerinden alınıyor (239 mesh, düz levha atılıyor) → **1.87 × 1.44 × 4.42 m**,
  yere tam oturuyor. 521.767 üçgen **213.559'a** sadeleştirildi (6.66 MB),
  4 tekerlek düğümü konum eşleştirmesiyle bulunup oyunun rig'ine bağlandı
  (`Steer_FL/Spin_FL` …) → tekerlekler dönüyor ve direksiyon çalışıyor.
  Yeni araç: `scripts/import_car_glb.mjs` (elle eklenen GLB'yi tek komutla
  oyuna hazırlar: ölçek, oturma, merkezleme, rig, sadeleştirme, cars_meta).
  Katalog 15 araç, tek dosya 25.49 MB.
- **v1.10.2** — **"Harita yüklenmiyor" düzeltildi** (v1.10.1 regresyonu).
  Chunk sistemi pistin büyük meshlerini (yol/zemin/duvar) "chunk'lamak anlamsız"
  diye filtreliyor, ama LOD yönetimi yine de onların `visible`/`castShadow`
  değerlerini ele geçiriyordu: oyuncu pistin uzak ucuna gittiğinde **tüm harita**
  gizleniyordu (`x=260` → 4/4 chunk gizli). Düzeltme: pist gövdeleri artık
  **pinned** — hiçbir koşulda gizlenmez, gölgesine dokunulmaz; mesafe culling'i
  yalnızca dekor parçalarına uygulanır. Ayrıca dünya kutusu hesabı
  `matrixWorld` üzerinden yapılıyor (ebeveyn transform'ları) → 4 chunk yerine
  **39 chunk**, 138 pinned pist mesh'i. VFX temizliği 1.2 sn ile
  seyrekleştirildi (kare atlaması yapmasın). Yeni test: pistte 28 noktalık
  ızgara taraması → **her noktada pist görünür**.
- **v1.10.1** — **TAKIL modu kasması** ve **rakip arabaların görünmemesi**
  düzeltildi. Rakip araç hatası: host, misafirin konum paketini iç içe
  (`{pos:{pos:{x,z}}}`) saklıyordu → istemcide `x/z` undefined olup araba
  **(0,0,0)** noktasına düşüyor, yani pistin dışında kalıyordu. Artık her iki
  biçim de tek düz forma normalize ediliyor (`_flattenPos`). Performans:
  **chunk sistemi** (60 m kareler, 110 m tam / 200 m düşük detay / dışı hiç
  çizilmez, saniyede 6 kontrol, ölçülen maliyet 0.04 ms), chunk sınırında
  lastik izi + duman temizliği, mobilde 1024² gölge ve 1.5× piksel tavanı ve
  **otomatik kalite düşürme** (düşük FPS'te piksel → gölge → dar görüş).
- **v1.10.0** — **🅿️ TAKIL MODU** ve **🌗 GÜNDÜZ/GECE DÖNGÜSÜ**. Takıl modu:
  ana menüde `🅿️ TAKIL` → tek başına serbest sürüş, `🤝 BULUŞMA AÇ` ile
  5 karakterlik oda (kod paylaş) ya da kodla katıl. Takıl modunda **geri sayım,
  süre ve skor yoktur** — sadece sürüş. **Sohbet** paneli: mesaj yaz/Enter,
  kendi mesajların mor, arkadaşlarınki camgöbeği, saat damgası, `temizle`;
  mesajlar P2P gider (host rölesi üzerinden), sunucuda saklanmaz. Gündüz/gece:
  oyun içi saat kendiliğinden akar (tam tur 4 dk), gökyüzü/sis/güneş/gölge/
  parlaklık saate göre değişir; sağ üstteki rozet saati ve bölümü gösterir,
  `⏸` ile döngü duraklatılır. Yeni test: `e2e-cruise.test.mjs` (45 kontrol —
  iki gerçek pencere, karşılıklı sohbet, gece/öğlen ışık farkı).
- **v1.9.1** — **"Arkadaş beni görüyor ama ben onu görmüyorum" düzeltildi.** Üç
  gerçek hata: (1) `getSnapshotSafe()` metodunun gövdesi hiç yazılmamıştı →
  lobi her açılışta `TypeError` ile yarıda kalıyor, oyuncu paneli boş kalıyordu;
  (2) **rakip araçlar pistte hiç çizilmiyordu** — konumlar ağdan geliyordu ama
  `remoteStates()` hiç çağrılmıyordu (artık `SkeletonUtils.clone` ile klonlanan
  GLB'ler 20 Hz'den yumuşatılarak çiziliyor, oyuncu ayrılınca araç siliniyor);
  (3) misafir oda sahibinin aracını göremiyordu (aynı `getSnapshotSafe` hatası).
  Regresyon testi: `e2e-online` artık **karşılıklı görünürlüğü iki yönde** ve
  pistte çizilen rakip arabaları doğruluyor (41 kontrol).
- **v1.9.0** — **ONLINE YARIŞ** (odalar, PeerJS/WebRTC). Ana menüye 🌐 **ONLINE**
  butonu: **ODA KUR**, **RASTGELE KATIL** (8 odaya kadar sırayla dener, kimse yoksa
  oda açar) ve **odaya kodla katılma**. Lobide **araç seçimi** (sahip olduğun
  araçlar, kilitliler garajı işaret eder), **HAZIRIM**, oda sahibinde **YARIŞI
  BAŞLAT**, **3‑2‑1‑GO geri sayımı**, 90 saniyelik drift sprinti, canlı süre +
  sıralama HUD'ı ve **sonuç ekranı**. Oda sahibi otoritedir (saat, sıralama),
  konumlar kozmetik; sıralama skor → en iyi seri → bitiş zamanı. Gerçek
  sinyal sunucusu (0.peerjs.com) + TURN rölesi (mobil ağlar için) kullanılır,
  böylece itch.io'da yayınlanan tek dosya sürümü doğrudan online oynanır.
  Yeni testler: `tests/e2e-online.test.mjs` — iki gerçek oyun penceresi
  (jsdom) oda kur→katıl→araç seç→hazır→geri sayım→yarış akışını uçtan uca
  doğrular (34 kontrol).
- **v1.8.1** — **AE86 Trueno gerçek GLB** olarak eklendi (4 ayrı tekerlek düğümü →
  gerçek pivotlar), **BMW M2 Widebody katalogdan silindi**: artık 14 aracın
  tamamı gerçek 3D modelle geliyor.
- **v1.8.0** — **Gerçek 3D modeller**: Nissan R35 PRO Drift (AIMGAIN GT-R),
  **Dodge Challenger SRT Hellcat** ve **Honda Civic Si** artık prosedürel gövde
  değil, Sketchfab'dan indirilip oyunun tekerlek rigine göre hazırlanmış gerçek
  GLB'ler. `scripts/build_sketchfab_cars.mjs` (geometriden tekerlek tespiti +
  pivot + rig + ölçek + doku/geometri optimizasyonu), `scripts/inspect_glb.mjs`
  ve `scripts/render_car.mjs` (model QA render'ı) eklendi. Tek dosya derlemesi
  3 yeni modeli de gömüyor (21.5 MB).
- **v1.7.0** — **BMW M2 Widebody Drift**, **Toyota AE-86 Drift** ve
  **Nissan R35 PRO Drift** eklendi (prosedürel gövdeler); Lamborghini ve Porsche
  kaldırıldı.
- **v1.6.0** — Ana menü **Araba · Oyun · Mağaza** olarak yenilendi (menü hatası
  giderildi), yeni **ALL** kodu (100.000.000 ₺), mağazada kod örneği gösterilmiyor.
- **v1.5.0** — **Ana menü** (ARABA OYNA / MAĞAZA), **mağaza**: her aracın fiyatı,
  başlangıç aracı hediye, drift puanı → ₺, promo kodu `HOT` = 10.000.000 ₺,
  `localStorage` kaydı. Multiplayer (PeerJS, oda kodu, botlar) tamamen kaldırıldı.
- **v1.4.0** — "Oda hep bulunamıyor" düzeltildi (TURN rölesi, oda kodu, tekrar dene).
- **v1.3.0** — Yükleme ekranı takılması düzeltildi, 47.7 MB → 12.8 MB,
  dayanıklı yükleyici, sağlam mod, yedek modeller, otomatik testler.
- **v1.2.0** — 10 araç, Multiplayer (PeerJS + botlar), Tokyo Drift araçları.
- **v1.1.0** — HOT DRİFT markası, garaj, drift skoru.
- **v1.0.0** — Cougar Circuit, 4 araç.

## Lisans

Model ve marka isimleri tanıtım amaçlıdır; ilgili hak sahiplerine aittir.
Kod MIT lisansı altında paylaşılabilir.

---

## 🧩 Yeni model ekleme (tek komut)

Sketchfab'dan indirdiğin (veya elindeki) bir `.glb`'yi oyuna hazırlamak için
`assets_src/sketchfab/` altına at ve çalıştır:

```bash
node scripts/build_sketchfab_cars.mjs --file assets_src/sketchfab/civic_hx.glb \
  --id civic_hx --name "1996 Honda Civic HX Coupe" --width 1.90 --ratio 0.6
```

Script modeli katalog ölçüsüne çeker, yere oturtur, **tekerlekleri geometriden
bulur** (silindirimsiler + 4 çeyrek küme; jant/lastik/disk/kaliper dahil),
`Steer_FL/FR → Spin_FL/FR`, `Spin_RL/RR` rigini kurar, dokuları küçültür ve
geometriyi sadeleştirir. Model tekerlekleri ayrı düğüm olarak getiriyorsa
pivotlar düğümden alınır:

```bash
node scripts/build_sketchfab_cars.mjs --file assets_src/sketchfab/x.glb \
  --id x --wheels Wheel1,Wheel2,Wheel3,Wheel4
```

Sonra modeli `src/data/carsCatalog.js`'e bir satır olarak ekle:

```js
{ id: "civic_hx", price: 0, tier: "🇯🇵 JDM", name: "1996 Honda Civic HX Coupe",
  file: "./models/civic_hx.glb", engineType: "i4_turbo",
  stats: {...}, physics: {...}, exhausts: [[0.42, 0.22, -2.05]], paintableMaterial: null }
```

`npm test` rigi ve ölçüleri doğrular; `npx tsx`/`node scripts/render_car.mjs`
ile 4 açıdan render alıp gözle kontrol edebilirsin.
