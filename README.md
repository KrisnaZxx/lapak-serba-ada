# Lapak Serba Ada

Marketplace multi-toko Indonesia berbasis web dengan fitur belanja fisik, produk digital PPOB, wallet & escrow, flash sale terjadwal, pencarian gambar, chat pembeli-penjual, serta panel seller dan admin.

## Fitur Utama

- **Etalase & Pencarian:** katalog multi-toko, filter kategori/harga/lokasi/rating, pencarian teks & gambar, wishlist, dan ulasan pembeli terverifikasi (dengan foto).
- **Keranjang & Checkout:** checkout multi-toko, variasi produk, voucher toko/platform, ongkir multi-kurir (OngkirHub), dan pembayaran via Wallet atau Midtrans (VA BCA/BNI/BRI/Mandiri/Permata/CIMB, GoPay, QRIS, ShopeePay, Kartu Kredit, Alfamart, Indomaret).
- **Produk Digital (PPOB):** pulsa, paket data, token PLN, e-wallet, dan voucher game via H2H MeloStore dengan pembayaran Wallet maupun Midtrans.
- **Flash Sale Harian:** reset harian otomatis per slot jam; seller dapat mengaktifkan program flash sale dan memilih produknya sendiri.
- **Akun & Keamanan:** login email/sandi (dengan proteksi brute-force & Cloudflare Turnstile), Google OAuth (PKCE), OTP email via Brevo, 2FA TOTP Authenticator, dan notifikasi WhatsApp via WAHA.
- **Interaksi & Bantuan:** chat langsung pembeli-penjual, pusat bantuan & live chat CS, serta notifikasi real-time.
- **Panel Seller & Admin:** manajemen toko, foto profil toko, produk & variasi, pesanan/resi, komisi affiliate, payout/escrow, dan moderasi admin.

## Tech Stack

- **Frontend:** Vite 8, JavaScript ES Modules, React 19 (lazy-loaded untuk halaman akun/checkout/seller/admin/PPOB), CSS native.
- **Backend:** Node.js (ESM), Express 5, Drizzle ORM, Sharp, QRCode.
- **Database:** PostgreSQL (Neon Serverless via WebSocket), skema `lapakserbada`.
- **Storage & CDN (tanpa duplikasi):**
  - **Foto dinamis** (produk, galeri, avatar, logo toko, foto ulasan) disimpan **hanya di Cloudflare R2** (`lapakserbada/...`) dan disajikan lewat `/cdn/img/...`.
  - **Aset statis aplikasi** (JS/CSS build, ikon, logo pembayaran, font, banner) disimpan **hanya di `dist/`** (origin VPS) dan otomatis di-cache oleh Cloudflare CDN (`max-age=31536000, immutable`).
- **Integrasi:** Midtrans Core API, OngkirHub, MeloStore H2H, Brevo API, Google OAuth 2.0, Cloudflare Turnstile, WAHA.

## Struktur Proyek

```text
.
├── index.html                        # Entry HTML
├── app.js                            # Router & storefront client
├── product-view.js                   # Render kartu & detail produk
├── account.jsx                       # Modul akun, alamat, checkout, pesanan, chat, admin
├── seller.jsx                        # Panel seller & manajemen produk/pesanan
├── commerce-ui.jsx                   # Modul wallet, PPOB, affiliate
├── styles.css / views.css            # Stylesheet utama & lazy-loaded
├── catalog.js                        # Data katalog awal untuk seed migrasi
├── assets/                           # Banner WebP, logo, favicon
├── public/                           # Aset statis (icons, payments, fonts, robots.txt)
├── server/
│   ├── index.js                      # Entry server Express & API utama
│   ├── db.js                         # Koneksi pool Neon PostgreSQL & Drizzle
│   ├── migrate.js                    # Migrasi skema & seed katalog awal
│   ├── schema.sql / commerce.sql / customer-experience.sql
│   ├── auth.js / security.js         # Autentikasi, Google OAuth, 2FA TOTP, rate limit
│   ├── products.js / categories.js / inventory.js / merchandising.js
│   ├── checkout.js / midtrans.js / order-settlement.js / vouchers.js
│   ├── wallet.js / ppob.js           # Ledger wallet & integrasi H2H MeloStore
│   ├── chat.js / support.js / whatsapp.js / mail.js
│   ├── images.js / r2.js / storage.js / regions.js
│   └── *.test.js                     # Unit test (node:test)
└── panduan-sandbox-midtrans-h2h.txt  # Panduan uji coba Midtrans & H2H sandbox
```

## Prasyarat

- Node.js 22+
- Database PostgreSQL (lokal atau Neon)
- Akun/API key sesuai fitur yang diaktifkan (lihat `.env.example`)

## Setup Lokal

1. **Clone repository & masuk folder proyek**
   ```bash
   git clone https://github.com/KrisnaZxx/lapak-serba-ada.git
   cd lapak-serba-ada
   ```

2. **Install dependensi**
   ```bash
   npm install
   ```

3. **Siapkan environment**
   ```bash
   cp .env.example .env
   ```
   Isi nilai variabel di `.env` (minimal `DB_*` atau `DATABASE_URL`, `AUTH_SECRET`, dan `PUBLIC_ORIGIN`).

4. **Jalankan migrasi database**
   ```bash
   npm run migrate
   ```

5. **Jalankan aplikasi**
   - Mode development (Vite frontend + API backend di 2 terminal):
     ```bash
     npm run dev
     npm start
     ```
   - Mode build produksi:
     ```bash
     npm run build
     npm start
     ```

## Variabel Environment

Lihat daftar lengkap di `.env.example`.

| Kategori | Variabel |
| --- | --- |
| Aplikasi | `PUBLIC_ORIGIN`, `NODE_ENV`, `PORT`, `AUTH_SECRET`, `BACKGROUND_WORKERS` |
| Database | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSLMODE`, `DB_CHANNEL_BINDING` (atau `DATABASE_URL`) |
| Auth & Email | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `OTP_SENDER_EMAIL`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` |
| Pembayaran & Kurir | `MIDTRANS_SERVER_KEY`, `ONGKIRHUB_API_KEY`, `ONGKIRHUB_WEBHOOK_SECRET` |
| PPOB H2H | `MELO_API_KEY`, `MELO_SECRET_KEY`, `MELO_WEBHOOK_SECRET`, `PPOB_OPEN` (`1` untuk membuka pembelian non-admin) |
| Storage R2 & AI | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_ENDPOINT`, `R2_REGION`, `AI_API_KEY`, `AI_MODEL` |
| WhatsApp (WAHA) | `WHATSAPP_BASE_URL`, `WHATSAPP_API_KEY`, `WHATSAPP_SESSION` |

## Testing & Build

```bash
# Jalankan seluruh unit test backend
node --test server/*.test.js

# Build produksi frontend ke folder dist/
npm run build
```

## Setup WhatsApp (WAHA)

1. Buka WAHA Dashboard (`WHATSAPP_BASE_URL/dashboard`), login memakai API Key WAHA (`WHATSAPP_API_KEY`).
2. Jika sesi lama berstatus `FAILED` atau `STOPPED`, klik **Logout / Delete** lalu buat/mulai sesi baru (`default` atau nama sesi aktif).
3. Klik **Start** → pindai **QR Code** dari aplikasi WhatsApp di HP (*Perangkat Tertaut → Tautkan Perangkat*).
4. Pastikan status sesi berubah menjadi **`WORKING`**.
5. Sesuaikan env di `.env` (lokal) dan `/etc/lapakserbada/app.env` (VPS):
   ```env
   WHATSAPP_BASE_URL=https://domain-waha-anda.com
   WHATSAPP_API_KEY=api_key_waha_anda
   WHATSAPP_SESSION=nama_sesi_waha_anda
   ```
6. Restart API (`sudo systemctl restart lapakserbada-api`), lalu uji tambah nomor WhatsApp di menu **Akun Saya → Pengaturan WhatsApp**.

## Deploy Produksi (VPS)

Arsitektur standar di VPS Linux (Nginx + Caddy HTTPS + systemd):

- Direktori aplikasi: `/opt/lapakserbada/app`
- Direktori hasil build frontend (root Nginx): `/opt/lapakserbada/dist`
- File environment layanan (`chmod 600 root:root`): `/etc/lapakserbada/app.env`
- Layanan systemd: `lapakserbada-api.service` dan `lapakserbada-edge.service`

Langkah rilis setelah update kode:
```bash
npm run build
# Sinkronkan source ke /opt/lapakserbada/app dan dist/ ke /opt/lapakserbada/dist
set -a && source /etc/lapakserbada/app.env && set +a
cd /opt/lapakserbada/app
node server/migrate.js
sudo systemctl restart lapakserbada-api
```

## Pengujian Sandbox

Panduan lengkap nomor VA, simulator pembayaran Midtrans sandbox, dan daftar SKU/nomor uji PPOB H2H tersedia di `panduan-sandbox-midtrans-h2h.txt`.
