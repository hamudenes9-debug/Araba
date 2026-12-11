# Home reposu için yeni chat promptu

Aşağıdaki metni olduğu gibi yeni chat'e yapıştır.

---

## 📋 KOPYALA-YAPIŞTIR

```
Kanka Home reposuna oyun portalımı yayınla. Her şey hazır, sadece taşımam gerekiyor.

HEDEF
  https://hamudenes9-debug.github.io/   (kök adres)
  Repo: hamudenes9-debug/Home  (public, main dalı, şu an boş)

KAYNAK (hazır, sadece kopyalanacak)
  Repo: hamudenes9-debug/Araba, dal: arena/e54399c6-araba
  Klasör: portal/   → index.html, hotdrift-hero.jpg, features_preview.png, README.md

YAPILACAK
  1. Home reposuna portal/ içeriğini push et (index.html kökte olacak)
     - .nojekyll dosyasını da ekle
     - Kapak görseli ve features_preview.png de gitsin
  2. Home → Settings → Pages → Deploy from a branch → main / (root)
     Ayarlanamıyorsa bana söyle, ben elle açarım.
  3. Build bitince doğrula: https://api.github.com/repos/hamudenes9-debug/Home/pages
     status = "built" olmalı.

ÖNEMLİ — diğer oyunların adresleri DEĞİŞMESİN
  Portal kartları şu adreslere gitmeli, aynen korunmalı:
    HOT DRİFT → https://hamudenes9-debug.github.io/Araba/HOT_DRIFT/
    OSM GO    → https://hamudenes9-debug.github.io/Osmgo/
  Oyunu Home'a KOPYALAMA, sadece portal sayfası gitsin. Oyun 34 MB,
  boşuna kopyalanmasın.

BİLİNEN ENGEL (çözümü biliyorum, uğraşma)
  - Arena'nın GitHub token'ı sadece Araba reposuna yazabiliyor; Home'a
    git push 403 veriyor. API ise "push: true" diyor.
    → Çözüm: kullanıcı Arena'da GitHub bağlantısını Home reposunu da
      kapsayacak şekilde yeniden bağlar, sonra push çalışır.
  - Sandbox'ta tarayıcı kurulamıyor (paket depoları kapalı, Chromium
    indirilemiyor). Tasarımı gözle göremezsin; HTML/CSS'i mantıkla
    doğrula, kullanıcı kendi tarayıcısında bakar.
  - /tmp'de .mjs dosyası bırakma: Python'un inspect.py'sini gölgeliyor.

BİTMESİ GEREKENLER
  □ https://hamudenes9-debug.github.io/ → portal açılıyor
  □ Portaldaki HOT DRİFT kartı → /Araba/HOT_DRIFT/ → oyun yükleniyor
  □ Portaldaki OSM GO kartı → /Osmgo/ → açılıyor
  □ Mobilde tek sütun, bozuk link yok
```

---

## 🔍 Neden Home'a taşıyoruz

| Ne | Şu an | Home'a geçince |
| --- | --- | --- |
| Portal | `/Araba/` | `/` ← kısa ve temiz adres |
| HOT DRİFT | `/Araba/HOT_DRIFT/` | değişmez |
| OSM GO | `/Osmgo/` | değişmez |

`/Araba/` adresindeki portal **çalışmaya devam eder** — iki adres de aynı sayfayı gösterir, eski linkler bozulmaz.

## 📌 Şu an ne yayında (kanıt)

```
portal  : 30.791 bayt   /Araba/index.html
oyun    : 871.454 bayt  /Araba/HOT_DRIFT/index.html
modeller: 19 dosya      /Araba/HOT_DRIFT/models/
build   : built (commit 31fc6f4)
```

Oyun **silinmedi** — `HOT_DRIFT/index.html` 871 KB, 19 model dosyası yerinde, build yeşil.

## 🛠 Yeni chatte kullanılacak komutlar

```bash
# portalı Home'a yayınla (yetki gelince)
node scripts/deploy_home.mjs

# sadece hazırlığı gör (push etmeden)
node scripts/deploy_home.mjs --dry-run

# kapak görselini yeniden üret
npm run art:portal

# portala yerel önizleme
PORT=5174 node scripts/serve.mjs   →  http://localhost:5174/portal
```

## ⚠️ Home reposuna yayın yapılırken dikkat

1. **`.nojekyll` şart** — yoksa Jekyll alt çizgili dosyaları atlar.
2. **Oyunu kopyalama** — 34 MB, gereksiz. Sadece `portal/` içeriği (≈290 KB).
3. **Yolları bozma** — `index.html` içindeki `./HOT_DRIFT/` görece linki Home'da çalışmaz; mutlak adres kullan: `https://hamudenes9-debug.github.io/Araba/HOT_DRIFT/`
4. **Build'i bekle** — 118 MB'lık Araba reposunda build ~5-10 dakika sürüyor; Home küçük olduğu için 1-2 dakikada biter.
