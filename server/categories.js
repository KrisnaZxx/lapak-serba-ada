import { Router } from "express";
import { query, transaction } from "./db.js";
import { clean, fail, limit, needUser } from "./security.js";

export const defaultCategories = [
  "Elektronik",
  "Handphone & Tablet",
  "Komputer & Laptop",
  "Pakaian",
  "Sepatu",
  "Tas & Aksesori",
  "Perawatan & Kecantikan",
  "Rumah Tangga",
  "Dapur",
  "Makanan & Minuman",
  "Kesehatan",
  "Ibu & Bayi",
  "Olahraga",
  "Otomotif",
  "Hobi & Mainan",
  "Alat Tulis & Kantor",
];

const validCategoryName = /^[\p{L}\p{N}][\p{L}\p{N} &,/-]{1,33}[\p{L}\p{N}]$/u;

export function normalizeCategory(input) {
  if (typeof input !== "string") return "";
  const value = input.trim().replace(/\s+/g, " ");
  if (!validCategoryName.test(value) || value.toLowerCase() === "semua")
    return "";
  return value;
}

export async function resolveOrCreateCategory(client, rawName, userId = null) {
  const normalized = normalizeCategory(rawName);
  if (!normalized)
    fail(
      400,
      "Nama kategori harus 3 sampai 35 karakter (huruf, angka, spasi, &, -, /).",
    );
  const {
    rows: [existing],
  } = await client.query(
    "SELECT name FROM lapakserbada.categories WHERE lower(name)=lower($1)",
    [normalized],
  );
  if (existing) return existing.name;
  const {
    rows: [{ size }],
  } = await client.query(
    "SELECT count(*)::int AS size FROM lapakserbada.categories",
  );
  if (size >= 500)
    fail(409, "Batas jumlah kategori tercapai. Pilih kategori yang tersedia.");
  await client.query(
    "INSERT INTO lapakserbada.categories(name,created_by) VALUES($1,$2) ON CONFLICT DO NOTHING",
    [normalized, userId],
  );
  const {
    rows: [resolved],
  } = await client.query(
    "SELECT name FROM lapakserbada.categories WHERE lower(name)=lower($1)",
    [normalized],
  );
  return resolved?.name || normalized;
}

export async function listCategories(_req, res) {
  const { rows } = await query(
    `SELECT c.name, count(p.id)::int AS count
    FROM lapakserbada.categories c
    LEFT JOIN lapakserbada.products p ON p.category=c.name AND p.active AND p.published
    GROUP BY c.name
    ORDER BY count DESC, c.name ASC`,
  );
  res
    .set("Cache-Control", "public, max-age=60, stale-while-revalidate=300")
    .json({ categories: rows });
}

export const categoriesApi = Router();

categoriesApi.post("/", async (req, res) => {
  const user = await needUser(req);
  if (user.role !== "admin") {
    const store = await query(
      "SELECT owner FROM lapakserbada.stores WHERE owner=$1 AND status='approved'",
      [user.id],
    );
    if (!store.rowCount) fail(403, "Toko perlu disetujui admin.");
  }
  await limit("category-create:" + user.id, 15, 60);
  const name = await transaction((client) =>
    resolveOrCreateCategory(client, req.body?.name, user.id),
  );
  res.status(201).json({ name });
});

categoriesApi.post("/admin/merge", async (req, res) => {
  const admin = await needUser(req, "admin");
  const fromRaw = clean(req.body?.from, 35).replace(/\s+/g, " ");
  const toNormalized = normalizeCategory(req.body?.to);
  if (!fromRaw || !toNormalized)
    fail(400, "Pilih kategori asal dan isi nama kategori tujuan yang valid.");
  const outcome = await transaction(async (client) => {
    const {
      rows: [source],
    } = await client.query(
      "SELECT name FROM lapakserbada.categories WHERE lower(name)=lower($1) FOR UPDATE",
      [fromRaw],
    );
    if (!source) fail(404, "Kategori asal tidak ditemukan.");
    if (source.name === toNormalized)
      fail(400, "Kategori asal dan tujuan sama.");
    let targetName = toNormalized;
    if (source.name.toLowerCase() === toNormalized.toLowerCase()) {
      await client.query(
        "UPDATE lapakserbada.categories SET name=$2 WHERE name=$1",
        [source.name, toNormalized],
      );
    } else {
      targetName = await resolveOrCreateCategory(
        client,
        toNormalized,
        admin.id,
      );
    }
    const moved = await client.query(
      "UPDATE lapakserbada.products SET category=$2 WHERE category=$1",
      [source.name, targetName],
    );
    await client.query(
      "UPDATE lapakserbada.vouchers SET category=$2 WHERE category=$1",
      [source.name, targetName],
    );
    await client.query(
      "UPDATE lapakserbada.catalog_activity SET category=$2 WHERE category=$1",
      [source.name, targetName],
    );
    await client.query(
      `UPDATE lapakserbada.product_drafts
      SET data=jsonb_set(data,'{category}',to_jsonb($2::text))
      WHERE data->>'category'=$1`,
      [source.name, targetName],
    );
    if (source.name.toLowerCase() !== targetName.toLowerCase()) {
      await client.query("DELETE FROM lapakserbada.categories WHERE name=$1", [
        source.name,
      ]);
    }
    return { from: source.name, to: targetName, moved: moved.rowCount };
  });
  res.json(outcome);
});

categoriesApi.post("/admin/delete", async (req, res) => {
  await needUser(req, "admin");
  const name = clean(req.body?.name, 35).replace(/\s+/g, " ");
  if (!name) fail(400, "Pilih kategori yang akan dihapus.");
  await transaction(async (client) => {
    const {
      rows: [existing],
    } = await client.query(
      "SELECT name FROM lapakserbada.categories WHERE lower(name)=lower($1) FOR UPDATE",
      [name],
    );
    if (!existing) fail(404, "Kategori tidak ditemukan.");
    const [{ rowCount: usedProducts }, { rowCount: usedVouchers }, { rowCount: usedDrafts }] =
      await Promise.all([
        client.query(
          "SELECT 1 FROM lapakserbada.products WHERE category=$1 LIMIT 1",
          [existing.name],
        ),
        client.query(
          "SELECT 1 FROM lapakserbada.vouchers WHERE category=$1 LIMIT 1",
          [existing.name],
        ),
        client.query(
          "SELECT 1 FROM lapakserbada.product_drafts WHERE data->>'category'=$1 LIMIT 1",
          [existing.name],
        ),
      ]);
    if (usedProducts || usedVouchers || usedDrafts)
      fail(
        409,
        "Kategori masih dipakai produk, draf, atau voucher. Gunakan fitur gabung/ganti nama.",
      );
    await client.query("DELETE FROM lapakserbada.categories WHERE name=$1", [
      existing.name,
    ]);
  });
  res.json({ ok: true });
});
