# 🎮 hamudenes9 — Oyun Portalı

Tüm oyunlar tek adreste: **https://hamudenes9-debug.github.io/Araba/**

| Oyun | Adres |
| --- | --- |
| 🔥 HOT DRİFT | https://hamudenes9-debug.github.io/Araba/HOT_DRIFT/ |
| 🎯 OSM GO | https://hamudenes9-debug.github.io/Osmgo/ |

## Yapı

```
index.html      → portal (oyun kartları)
hotdrift.jpg    → HOT DRİFT kart görseli
HOT_DRIFT/      → HOT DRİFT oyunu (index.html + models/)
```

## Yeni oyun eklemek

1. Oyunun reposunda **Settings → Pages** ile GitHub Pages'i aç (adres `/<Repo>/`).
2. Bu dosyadaki (`index.html`) `#games` bölümüne yeni bir `<a class="card">` ekle.
3. Oyun sayısı ve yıl otomatik güncellenir.

## Kök adres (opsiyonel)

`https://hamudenes9-debug.github.io/` kökünün çalışması için GitHub'da
**`hamudenes9-debug`** adlı bir kullanıcı hesabı (ya da `hamudenes9-debug.github.io`
adlı repo) olması gerekir. Şu an kök adres 404; oyunlar `/Araba/` altında yayında.
