ALTER TABLE lapakserbada.users ADD COLUMN IF NOT EXISTS username text;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='lapakserbada' AND table_name='users'
      AND column_name='username' AND is_nullable='YES'
  ) THEN
    ALTER TABLE lapakserbada.users ALTER COLUMN username SET DEFAULT ('user_' || replace(gen_random_uuid()::text,'-',''));
    UPDATE lapakserbada.users SET username='user_' || replace(gen_random_uuid()::text,'-','') WHERE username IS NULL;
    ALTER TABLE lapakserbada.users ALTER COLUMN username SET NOT NULL;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON lapakserbada.users(lower(username));

CREATE TABLE IF NOT EXISTS lapakserbada.profile_photos (
  owner uuid PRIMARY KEY REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  id uuid NOT NULL UNIQUE,
  mime text NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 12 AND 524288)
);

INSERT INTO lapakserbada.support_faq(question,answer)
SELECT question,answer FROM (VALUES
  ('Bagaimana melanjutkan pembayaran?', 'Buka Akun → Pesanan saya, buka pembayaran yang belum selesai, lalu pilih Lanjutkan pembayaran jika tautannya tersedia.'),
  ('Mengapa pembayaran belum terkonfirmasi?', 'Periksa halaman Status pembayaran atau Pesanan saya. Jangan membayar dua kali. Jika dana sudah terpotong tetapi status belum berubah, hubungi customer service.'),
  ('Apa yang terjadi jika pembayaran kedaluwarsa?', 'Pembayaran yang kedaluwarsa tidak dapat dilanjutkan. Periksa status di Pesanan saya, lalu buat pesanan baru jika perlu.'),
  ('Mengapa ongkir setiap toko berbeda?', 'Ongkir dihitung per toko berdasarkan alamat asal toko, tujuan, berat barang, dan layanan kurir yang dipilih.'),
  ('Apa yang harus dilakukan jika resi belum muncul?', 'Resi tampil di Pesanan saya setelah diterbitkan penyedia pengiriman. Jika proses tidak bergerak atau ada kendala, hubungi customer service.'),
  ('Bagaimana melihat perkembangan paket?', 'Buka Akun → Pesanan saya, pilih pesanan, lalu lihat status pengiriman dan nomor resi. Tampilan ini bukan pelacakan GPS.'),
  ('Apa yang harus dilakukan jika paket diterima tetapi barang bermasalah?', 'Buka rincian pesanan dan pilih Ajukan komplain. Jelaskan masalahnya agar dapat ditinjau. Jangan bagikan kata sandi, OTP, atau data kartu.'),
  ('Bagaimana memantau pengembalian dana?', 'Buka rincian pesanan dan lihat status refund. Jika hasilnya belum jelas, hubungi customer service.'),
  ('Bagaimana memberi rating produk?', 'Setelah status paket diterima, buka Pesanan saya dan pilih Tulis ulasan pada produk. Satu ulasan diizinkan per produk per pesanan.'),
  ('Mengapa voucher tidak dapat digunakan?', 'Periksa masa berlaku, minimum belanja, kuota, batas penggunaan, serta toko, kategori, atau produk yang dicakup voucher.'),
  ('Bagaimana mengganti foto profil?', 'Buka Akun → Edit profil dan pilih foto JPG, PNG, atau WebP hingga 12 MB. Foto diperkecil otomatis dan dapat terlihat di ulasan pembelianmu.'),
  ('Bagaimana menambahkan nomor WhatsApp?', 'Buka Akun → Edit profil → WhatsApp, pilih Tambahkan nomor, lalu verifikasi dengan kode yang dikirim.'),
  ('Bagaimana mengaktifkan notifikasi WhatsApp?', 'Verifikasi nomor di Edit profil, lalu aktifkan pilihan menerima kabar pembayaran dan pengiriman.'),
  ('Bagaimana membuka toko?', 'Buka Akun → Toko saya dan ajukan nama serta deskripsi toko. Setelah disetujui, lengkapi alamat asal dan kelola produk.'),
  ('Bagaimana menghubungi customer service?', 'Buka Akun → Bantuan → Buka chat. Kirim pertanyaan, lalu pilih Hubungi customer service untuk meminta admin bergabung.')
) AS defaults(question,answer)
WHERE NOT EXISTS (SELECT 1 FROM lapakserbada.support_faq f WHERE f.question=defaults.question);

UPDATE lapakserbada.support_faq
SET answer='Buka Akun → Edit profil dan pilih foto JPG, PNG, atau WebP hingga 12 MB. Foto diperkecil otomatis dan dapat terlihat di ulasan pembelianmu.'
WHERE question='Bagaimana mengganti foto profil?'
  AND answer='Buka Akun → Edit profil dan pilih foto JPG, PNG, atau WebP hingga 512 KB. Foto dapat terlihat di ulasan pembelianmu.';
