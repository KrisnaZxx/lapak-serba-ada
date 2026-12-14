import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pool, transaction } from "./db.js";
import { products } from "../catalog.js";
import { defaultCategories } from "./categories.js";
import { storageConfigured, readPhoto, savePhoto } from "./storage.js";

const syncR2 =
  process.argv.includes("--sync-r2") || process.env.SYNC_R2_ON_MIGRATE === "true";

async function runMigration(client, id, work) {
  const { rowCount } = await client.query(
    "SELECT 1 FROM lapakserbada.schema_migrations WHERE id=$1",
    [id],
  );
  if (rowCount) return false;
  await work();
  await client.query(
    "INSERT INTO lapakserbada.schema_migrations(id) VALUES($1)",
    [id],
  );
  return true;
}

try {
  const [schemaSql, cxSql, commerceSql] = await Promise.all([
    readFile(new URL("./schema.sql", import.meta.url), "utf8"),
    readFile(new URL("./customer-experience.sql", import.meta.url), "utf8"),
    readFile(new URL("./commerce.sql", import.meta.url), "utf8"),
  ]);

  await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('lapakserbada_migrate'))");
    await client.query("CREATE SCHEMA IF NOT EXISTS lapakserbada");
    await client.query(
      `CREATE TABLE IF NOT EXISTS lapakserbada.schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`,
    );
    await client.query(schemaSql);
    await client.query(cxSql);
    await client.query(commerceSql);

    await runMigration(client, "20261206_backfill_delivered_at", async () => {
      await client.query(
        `UPDATE lapakserbada.orders SET delivered_at=shipment_updated_at
        WHERE delivered_at IS NULL AND shipment_status='delivered' AND shipment_updated_at IS NOT NULL`,
      );
    });

    await runMigration(client, "20261206_monetary_bigint_and_gallery_unique", async () => {
      const columns = [
        ["products", "price"],
        ["products", "old_price"],
        ["orders", "total"],
        ["orders", "refund_amount"],
        ["orders", "shipping_cost"],
        ["orders", "discount"],
        ["payments", "total"],
        ["vouchers", "value"],
        ["vouchers", "minimum"],
        ["vouchers", "max_discount"],
        ["product_variants", "price"],
        ["flash_sales", "price"],
        ["wallet_transfers", "amount"],
        ["wallet_topups", "amount"],
        ["wallet_withdrawals", "amount"],
        ["ppob_orders", "price"],
      ];
      for (const [table, column] of columns) {
        await client.query(
          `DO $$
          BEGIN
            IF EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema='lapakserbada' AND table_name='${table}'
                AND column_name='${column}' AND data_type='integer'
            ) THEN
              ALTER TABLE lapakserbada.${table} ALTER COLUMN ${column} TYPE bigint;
            END IF;
          END $$`,
        );
      }
      await client.query(
        `DELETE FROM lapakserbada.product_gallery g
        WHERE g.object_key IS NULL AND g.ctid NOT IN (
          SELECT min(ctid) FROM lapakserbada.product_gallery WHERE object_key IS NULL GROUP BY product_id
        )`,
      );
      await client.query(
        `DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid='lapakserbada.product_gallery'::regclass
              AND conname='product_gallery_product_id_object_key_key'
          ) THEN
            ALTER TABLE lapakserbada.product_gallery
              DROP CONSTRAINT product_gallery_product_id_object_key_key;
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid='lapakserbada.product_gallery'::regclass
              AND conname='product_gallery_product_object_unique'
          ) THEN
            ALTER TABLE lapakserbada.product_gallery
              ADD CONSTRAINT product_gallery_product_object_unique UNIQUE NULLS NOT DISTINCT (product_id, object_key);
          END IF;
        END $$`,
      );
    });

    for (const product of products) {
      await client.query(
        `INSERT INTO lapakserbada.products(id,name,shop,category,price,old_price,rating,sold,stock,image,description,active,variant_axes,gallery_ids,affiliate_enabled)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT(id) DO NOTHING`,
        [
          product.id,
          product.name,
          product.shop,
          product.category,
          product.price,
          product.oldPrice ?? null,
          String(product.rating ?? "0"),
          product.sold ?? 0,
          product.stock ?? 0,
          product.image,
          product.description,
          product.active ?? true,
          product.axes ?? [],
          product.photoIds ?? null,
          product.affiliateEnabled ?? false,
        ],
      );
    }

    for (const shop of new Set(products.map((product) => product.shop))) {
      const existingStore = await client.query(
        "SELECT owner FROM lapakserbada.stores WHERE name=$1 LIMIT 1",
        [shop],
      );
      if (existingStore.rowCount) continue;
      const hex = createHash("sha256")
        .update("lapakserbada-catalog:" + shop)
        .digest("hex");
      const owner = [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20, 32),
      ].join("-");
      const email = hex.slice(0, 12) + "@example.invalid";
      await client.query(
        "INSERT INTO lapakserbada.users(id,email,name,password,role) VALUES($1,$2,$3,'disabled','seller') ON CONFLICT DO NOTHING",
        [owner, email, shop],
      );
      const sender = {
        name: shop,
        phone: "081200000001",
        email,
        address: "Jalan Contoh Raya No. 1, Setiabudi",
        location: {
          province: "DKI Jakarta",
          city: "Jakarta Selatan",
          district: "Setia Budi",
          subdistrict: "Setiabudi",
          zipcode: "12910",
        },
      };
      await client.query(
        `INSERT INTO lapakserbada.stores(owner,name,description,status,sender)
        VALUES($1,$2,'','approved',$3) ON CONFLICT DO NOTHING`,
        [owner, shop, sender],
      );
      await client.query(
        `UPDATE lapakserbada.products SET owner=$1,weight_grams=500
        WHERE shop=$2 AND id=ANY($3::integer[]) AND owner IS NULL AND EXISTS(SELECT 1 FROM lapakserbada.stores WHERE owner=$1)`,
        [
          owner,
          shop,
          products
            .filter((product) => product.shop === shop)
            .map((product) => product.id),
        ],
      );
    }

    for (const product of products) {
      await client.query(
        `INSERT INTO lapakserbada.product_reviews(product_id,reviewer,score,message)
        VALUES($1,'Dina',5,'Barang sesuai foto dan sampai dengan aman.'),($1,'Rizky',4,'Produknya sesuai deskripsi.')
        ON CONFLICT DO NOTHING`,
        [product.id],
      );
    }

    await runMigration(client, "20261206_dynamic_categories", async () => {
      // Konsolidasikan kategori lama yang tumpang tindih ke taksonomi awal yang rapi.
      await client.query(
        `UPDATE lapakserbada.products SET category='Handphone & Tablet'
        WHERE category='Handphone'
          OR (category='Elektronik'
            AND name ~* '(iphone|xiaomi|redmi|realme|oppo|samsung galaxy|vivo|poco|infinix|tecno)'
            AND name !~* '(adaptor|charger|kabel|case|casing|watch|earbud|headset)')`,
      );
      await client.query(
        `UPDATE lapakserbada.products SET category=CASE
          WHEN category='Aksesoris' THEN 'Tas & Aksesori'
          WHEN category='Perawatan' THEN 'Perawatan & Kecantikan'
          WHEN category='Makanan' THEN 'Makanan & Minuman'
          WHEN category='Alat Tulis' THEN 'Alat Tulis & Kantor'
          WHEN category='Fashion' AND name ~* '(sepatu|sneaker|sandal|wedge|boot)' THEN 'Sepatu'
          WHEN category='Fashion' AND name ~* '(tas|dompet|jam|belt|sabuk|topi)' THEN 'Tas & Aksesori'
          WHEN category='Fashion' THEN 'Pakaian'
          ELSE category END
        WHERE category IN ('Aksesoris','Perawatan','Makanan','Alat Tulis','Fashion')`,
      );
      await client.query(
        `UPDATE lapakserbada.vouchers SET category=CASE
          WHEN category='Handphone' THEN 'Handphone & Tablet'
          WHEN category='Aksesoris' THEN 'Tas & Aksesori'
          WHEN category='Perawatan' THEN 'Perawatan & Kecantikan'
          WHEN category='Makanan' THEN 'Makanan & Minuman'
          WHEN category='Alat Tulis' THEN 'Alat Tulis & Kantor'
          WHEN category='Fashion' THEN 'Pakaian'
          ELSE category END
        WHERE category IN ('Handphone','Aksesoris','Perawatan','Makanan','Alat Tulis','Fashion')`,
      );
      await client.query(
        `UPDATE lapakserbada.catalog_activity SET category=CASE
          WHEN category='Handphone' THEN 'Handphone & Tablet'
          WHEN category='Aksesoris' THEN 'Tas & Aksesori'
          WHEN category='Perawatan' THEN 'Perawatan & Kecantikan'
          WHEN category='Makanan' THEN 'Makanan & Minuman'
          WHEN category='Alat Tulis' THEN 'Alat Tulis & Kantor'
          WHEN category='Fashion' THEN 'Pakaian'
          ELSE category END
        WHERE category IN ('Handphone','Aksesoris','Perawatan','Makanan','Alat Tulis','Fashion')`,
      );
      for (const name of defaultCategories) {
        await client.query(
          "INSERT INTO lapakserbada.categories(name) VALUES($1) ON CONFLICT DO NOTHING",
          [name],
        );
      }
      await client.query(
        `INSERT INTO lapakserbada.categories(name)
        SELECT DISTINCT btrim(category) FROM lapakserbada.products
        WHERE NULLIF(btrim(category),'') IS NOT NULL
        ON CONFLICT DO NOTHING`,
      );
    });
  });

  // Sinkronisasi aset R2 dipisahkan dari transaksi migrasi DB agar tidak menggagalkan skema.
  if (syncR2 && storageConfigured) {
    const photoKeys = JSON.parse(
      await readFile(
        new URL("./data/catalog-photo-keys.json", import.meta.url),
        "utf8",
      ),
    );
    for (const product of products) {
      const {
        rows: [image],
      } = await pool.query(
        "SELECT mime,content,cos_key FROM lapakserbada.product_images WHERE product_id=$1",
        [product.id],
      );
      if (image?.cos_key) continue;
      const mime =
        image?.mime ||
        (product.image.endsWith(".webp") ? "image/webp" : "image/jpeg");
      const key = image?.content
        ? await savePhoto(product.id, mime, image.content)
        : photoKeys[product.id];
      if (!key) {
        console.warn("Lewati sinkronisasi R2: tidak ada key untuk produk", product.id);
        continue;
      }
      const stored = await readPhoto(key);
      if (
        createHash("sha256").update(stored).digest("hex") !==
        key.split("/").at(-1).split(".")[0]
      )
        throw new Error("Verifikasi foto R2 gagal untuk produk " + product.id);
      await pool.query(
        `INSERT INTO lapakserbada.product_images(product_id,mime,content,cos_key) VALUES($1,$2,NULL,$3)
        ON CONFLICT(product_id) DO UPDATE SET mime=excluded.mime,content=NULL,cos_key=excluded.cos_key`,
        [product.id, mime, key],
      );
    }
  }
  console.log("Skema Lapak Serba Ada dan katalog awal siap.");
} finally {
  await pool.end();
}
