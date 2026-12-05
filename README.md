# 🔥 HOT DRİFT

Three.js ile yazılmış, **tek HTML dosyasında** çalışan 3D drift oyunu.
Cougar Circuit pisti, **10 efsane araç**, dokunmatik + klavye kontrolü ve
**WebRTC (PeerJS) tabanlı online multiplayer**. itch.io HTML5 gömülmeleriyle uyumludur.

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
| **`E`** | **Araç seçimi / garaj** (menüdeyken aracı değiştirir) |
| `1`–`9`, `0` | Doğrudan araç seçimi |
| `P` | Multiplayer lobisi |
| `Q` | Kolay drift asistanı aç/kapa |
| `C` | Kamera modu · `R` yola dön · `M` ses · `ESC` ana menü |

### Mobil Modu
Ekranın altında dokunmatik gaz/fren pedalları, kaydırmalı direksiyon pedi ve
el freni düğmesi bulunur. Sağ üstteki garaj düğmesiyle araç değiştirilir.

---

## 🏎️ Araçlar (10)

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

Her araç kendi fizik profiline (güç, ağırlık, direksiyon açısı, drift kolaylığı),
motor sesine ve tekerlek rigine (`Steer_FL/FR`, `Spin_FL/FR/RL/RR`) sahiptir.
Drift mekaniği bilinçli olarak **affedici**: el freni + direksiyon ile araç hızla
yanlar, bırakınca kendini toparlar.

---

## 🌐 Multiplayer (itch.io uyumlu)

### Oda kodu: nasıl çalışır, neden bazen "bulunamadı" der?

Oda kodu **oyunu kurduğun anda** ekranda görünür (`ODA KODUN` paneli) ve tek
tıkla kopyalanır / davet linki olarak paylaşılır. "Oda bulunamadı" mesajı
genellikle şu üç sebepten biridir — arayüzdeki **🔍 BAĞLANTI TESTİ** butonu
hangisi olduğunu ölçüp söyler:

| Belirti | Sebep | Çözüm |
| --- | --- | --- |
| "Sinyal sunucusuna ulaşılamadı" | `0.peerjs.com` engelli/yavaş (okul/iş ağı, VPN, bazı operatörler) | "⟳ TEKRAR DENE"; olmazsa aynı ağda deneyin |
| "Oda bulunamadı: KOD" | Kod yanlış **veya** oda sahibi oyunu kapatmış/sekme arka planda | Kodu tekrar kontrol et, sahibi oyunu açık tutsun |
| "27 saniye sonra bağlanılamadı" | Ağ SIM/NAT arkasında ve TURN rölesi engelli | Farklı ağ (mobil hotspot) deneyin |

**TURN rölesi kritik:** İki oyuncu da mobil/ev ağındaysa (SIM arkası), STUN
tek başına yetmez. Kod artık PeerJS'in varsayılan TURN sunucularını **silmez**,
aksine korur ve üzerine ek STUN ekler. (Eski sürümde `config` vermek varsayılan
TURN listesini eziyordu → "oda hep bulunamıyor" hatasının baş sorumlusu.)

**Yerel mod dürüsttür:** Sinyal sunucusu erişilemezse oda yine kurulur (aynı
tarayıcıdaki sekmeler + AI tandem botları çalışır) ama arayüz bunu
`📴 YEREL` olarak işaretler — "bağlandı" yalanı söylenmez.

**Davet linki:** `HOT_DRIFT.html?room=KOD` biçimindeki bağlantı, oyunu açan
kişide kodu otomatik doldurur (itch.io dahil her yerde çalışır).

Üç katman birlikte çalışır:

1. **WebRTC P2P (PeerJS, oda kodu)** — Gerçek online oda. Sunucu gerekmez;
   sadece PeerJS'in genel sinyalizasyon servisi kullanılır.
2. **BroadcastChannel** — Aynı tarayıcıda açık sekmeler arasında anında senkron.
3. **AI Tandem Botları** — Han (RX-7), Brian (R34), Sean (Evo IX) yapay zekâ rakipleri.

**itch.io notu:** Oyun iframe içinde çalışırken WebRTC ve `BroadcastChannel`
sorunsuz çalışır (HTTPS gerekir, itch.io sağlar). Yalnızca özel bir sinyal
sunucusu kullanmıyorsanız PeerJS'in varsayılan bulut sunucusuna erişim gerekir;
kurumsal/okul ağlarında bu engellenebilir — o durumda **Bot Rakipleri** ve
**BroadcastChannel** modları çalışmaya devam eder, oyun asla kilitlenmez.

---

## 🧱 Mimari

```
src/
  main.js                    Oyun döngüsü, sahne, kamera, HUD, menü, garaj
  assets/assetLoader.js      Dayanıklı varlık yükleyici (gömülü + ağ + zaman aşımı)
  physics/DriftPhysics.js    Drift fiziği (affedici ayarlar, nitro, vites)
  physics/TrackCollider.js   Pist çarpışma/kot kodlayıcısı
  vfx/DriftVFX.js            Lastik dumanı, iz kaydı
  audio/SoundEngine.js       WebAudio motor/patlama sesleri
  network/MultiplayerManager.js  PeerJS + BroadcastChannel + AI botlar
  data/carsCatalog.js        10 aracın spesifikasyonları
  template.html / style.css  Tek dosya HTML iskeleti ve UI

scripts/
  build_assets.py …          Kaynak .usdz/.zip dosyalarından GLB üretimi
  optimize_models.mjs        Mesh sadeleştirme + doku normalizasyonu + niceleme
  build_single_html.mjs      Vite bundle + gzip/base64 gömme → HOT_DRIFT.html
  serve.mjs                  Geliştirme/önizleme sunucusu
  verify_build.mjs           Üretilen dosyaların doğrulanması
  render_compare.mjs         Orijinal/optimize model görsel karşılaştırma (QA)

tests/
  geometry.test.mjs          Boyut + rig doğrulaması (10 araç)
  gameplay.test.mjs          Fizik/drift davranışı (10 araç)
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

- **v1.4.0** — "Oda hep bulunamıyor" düzeltildi: TURN rölesi korunuyor,
  oda kodu anında görünür, bağlantı testi + tekrar dene, davet linki.
- **v1.3.0** — Yükleme ekranı takılması düzeltildi, 47.7 MB → 12.8 MB,
  dayanıklı yükleyici, sağlam mod, yedek modeller, otomatik testler.
- **v1.2.0** — 10 araç, Multiplayer (PeerJS + botlar), Tokyo Drift araçları.
- **v1.1.0** — HOT DRİFT markası, garaj, drift skoru.
- **v1.0.0** — Cougar Circuit, 4 araç.

## Lisans

Model ve marka isimleri tanıtım amaçlıdır; ilgili hak sahiplerine aittir.
Kod MIT lisansı altında paylaşılabilir.
