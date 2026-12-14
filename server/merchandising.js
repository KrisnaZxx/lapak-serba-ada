import { randomUUID } from "node:crypto";
import { Router } from "express";
import { catalog, db, notify, query, transaction } from "./db.js";
import { inArray } from "drizzle-orm";
import { productId, uuid } from "./products.js";
import {
  clean,
  cookieOptions,
  fail,
  limit,
  needUser,
  sessionUser,
} from "./security.js";

export const merchandising = Router();

export async function homeProducts(req, res) {
  const seed = typeof req.query.seed === "string" ? req.query.seed : "";
  const cutoff = Number(req.query.cutoff);
  const cursorScore = Number(req.query.score);
  const cursorHash = req.query.hash;
  const hasCursor = cursorHash !== undefined;
  if (
    !uuid.test(seed) ||
    !Number.isSafeInteger(cutoff) ||
    cutoff > Date.now() + 60000 ||
    cutoff < Date.now() - 86400000 ||
    (hasCursor &&
      (!Number.isSafeInteger(cursorScore) ||
        !/^[a-f0-9]{32}$/.test(cursorHash)))
  )
    fail(400, "Halaman rekomendasi tidak valid.");
  const user = await sessionUser(req);
  const category = clean(req.query.category, 35);
  const { rows } = await query(
    `WITH recent AS (
      SELECT kind,value,category,CASE WHEN created_at>$2::timestamptz-interval '7 days' THEN 2 ELSE 1 END AS weight
      FROM lapakserbada.catalog_activity
      WHERE customer=$1 AND created_at<=$2 AND created_at>=$2::timestamptz-interval '90 days'
      ORDER BY created_at DESC LIMIT 120
    ), categories AS (
      SELECT category,sum(weight*CASE WHEN kind='view' THEN 4 ELSE 2 END)::int AS score
      FROM recent GROUP BY category
    ), viewed AS (
      SELECT value,sum(weight*2)::int AS score FROM recent WHERE kind='view' GROUP BY value
    ), ordered AS (
      SELECT p.id,md5(p.id::text || $3) AS hash,
      COALESCE(c.score,0)*3 + COALESCE(v.score,0) +
      CASE WHEN get_byte(decode(md5(p.id::text || $3),'hex'),0)%5=0
        THEN COALESCE((SELECT round(avg(score))::int FROM categories),0)*2 ELSE 0 END AS score
      FROM lapakserbada.products p LEFT JOIN categories c ON c.category=p.category
      LEFT JOIN viewed v ON v.value=p.id::text WHERE p.active AND p.stock>0 AND ($4='' OR p.category=$4)
    ) SELECT id,hash,score FROM ordered WHERE $5::text IS NULL OR score<$6 OR (score=$6 AND hash>$5)
    ORDER BY score DESC,hash LIMIT 13`,
    [
      user?.id || null,
      new Date(cutoff),
      seed,
      category,
      hasCursor ? cursorHash : null,
      hasCursor ? cursorScore : null,
    ],
  );
  const page = rows.slice(0, 12);
  const products = page.length
    ? await db
        .select()
        .from(catalog)
        .where(
          inArray(
            catalog.id,
            page.map(({ id }) => id),
          ),
        )
    : [];
  const byId = new Map(products.map((product) => [product.id, product]));
  const ids = page.map(({ id }) => id);
  const [cities, offers] = ids.length
    ? await Promise.all([
        query(
          `SELECT p.id,s.sender->'location'->>'city' AS city
          FROM lapakserbada.products p LEFT JOIN lapakserbada.stores s ON s.owner=p.owner
          WHERE p.id=ANY($1::int[])`,
          [ids],
        ),
        currentOffers(ids),
      ])
    : [{ rows: [] }, []];
  const cityById = new Map(cities.rows.map(({ id, city }) => [id, city || ""]));
  const flashById = new Map();
  for (const offer of offers) {
    const prev = flashById.get(offer.productId);
    if (!prev || offer.price < prev.price) flashById.set(offer.productId, offer);
  }
  res.json({
    products: page
      .map(({ id }) => {
        const product = byId.get(id);
        if (!product) return null;
        const flash = flashById.get(id);
        return {
          ...product,
          city: cityById.get(id) || "",
          ...(flash
            ? {
                flashPrice: flash.price,
                flashOldPrice: flash.regularPrice,
                flashEndsAt: flash.endsAt,
              }
            : {}),
        };
      })
      .filter(Boolean),
    hasMore: rows.length > 12,
    cursor: page.length
      ? { hash: page.at(-1).hash, score: page.at(-1).score }
      : null,
  });
}

merchandising.post("/activity", async (req, res) => {
  const user = await sessionUser(req);
  if (!user) return res.json({ ok: true });
  await limit("catalog-activity:" + user.id, 100, 15);
  const { kind, product, term } = req.body || {};
  let value, categories;
  if (kind === "view") {
    value = String(productId(product));
    ({ rows: categories } = await query(
      "SELECT category FROM lapakserbada.products WHERE id=$1 AND active",
      [value],
    ));
  } else if (kind === "search") {
    value = clean(term, 80).toLocaleLowerCase("id");
    if (value.length < 2) return res.json({ ok: true });
    const escaped = value.replace(/[\\%_]/g, "\\$&");
    ({ rows: categories } = await query(
      `SELECT category FROM lapakserbada.products WHERE active AND (name ILIKE $1 OR category ILIKE $1)
      GROUP BY category ORDER BY count(*) DESC,category LIMIT 1`,
      ["%" + escaped + "%"],
    ));
  } else fail(400, "Aktivitas tidak valid.");
  if (kind === "view" && !categories.length) return res.json({ ok: true });
  await query(
    `INSERT INTO lapakserbada.catalog_activity(customer,kind,value,category,bucket)
    VALUES($1,$2,$3,$4,floor(extract(epoch FROM now())/600)::bigint) ON CONFLICT DO NOTHING`,
    [user.id, kind, value, categories[0]?.category || null],
  );
  res.json({ ok: true });
});

merchandising.post("/activity/reset", async (req, res) => {
  const user = await needUser(req);
  await query("DELETE FROM lapakserbada.catalog_activity WHERE customer=$1", [
    user.id,
  ]);
  res.json({ ok: true });
});

export function affiliateVisitor(req) {
  const value = /(?:^|;\s*)lsa_affiliate=([a-f0-9-]{36})(?:;|$)/i.exec(
    req.headers.cookie || "",
  )?.[1];
  return uuid.test(value) ? value : null;
}

merchandising.post("/affiliate/visit", async (req, res) => {
  const { ref, product } = req.body || {};
  if (!uuid.test(ref)) fail(400, "Tautan affiliate tidak valid.");
  const user = await sessionUser(req);
  await limit("affiliate-visit:" + (user?.id || req.ip), 100, 15);
  const visitor = affiliateVisitor(req) || randomUUID();
  const result = await query(
    `INSERT INTO lapakserbada.affiliate_visits(visitor,product_id,link_id)
    SELECT $1,p.id,l.id FROM lapakserbada.affiliate_links l JOIN lapakserbada.products p ON p.id=l.product_id
    WHERE l.id=$2 AND p.id=$3 AND p.active AND p.affiliate_enabled AND p.owner IS DISTINCT FROM l.affiliate
      AND l.affiliate IS DISTINCT FROM $4::uuid AND p.owner IS DISTINCT FROM $4::uuid
    ON CONFLICT(visitor,product_id) DO UPDATE SET link_id=excluded.link_id,clicked_at=now()`,
    [visitor, ref, productId(product), user?.id || null],
  );
  if (result.rowCount)
    res.cookie("lsa_affiliate", visitor, {
      ...cookieOptions,
      maxAge: 7 * 86400000,
    });
  res.json({ ok: true });
});

export async function affiliatesFor(client, req, buyer, ids) {
  const visitor = affiliateVisitor(req);
  if (!visitor) return new Map();
  const { rows } = await client.query(
    `SELECT p.id,l.affiliate FROM lapakserbada.affiliate_visits v
    JOIN lapakserbada.affiliate_links l ON l.id=v.link_id JOIN lapakserbada.products p ON p.id=v.product_id
    WHERE v.visitor=$1 AND p.id=ANY($2::int[]) AND v.clicked_at>now()-interval '7 days'
      AND p.affiliate_enabled AND l.affiliate<>$3 AND l.affiliate<>p.owner AND p.owner<>$3`,
    [visitor, ids, buyer],
  );
  return new Map(rows.map(({ id, affiliate }) => [id, affiliate]));
}

merchandising.post("/affiliate/links", async (req, res) => {
  const user = await needUser(req);
  await limit("affiliate-link:" + user.id, 40, 15);
  const {
    rows: [link],
  } = await query(
    `INSERT INTO lapakserbada.affiliate_links(id,affiliate,product_id)
    SELECT $1,$2,p.id FROM lapakserbada.products p WHERE p.id=$3 AND p.active AND p.affiliate_enabled AND p.owner<>$2
    ON CONFLICT(affiliate,product_id) DO UPDATE SET affiliate=excluded.affiliate RETURNING id,product_id`,
    [randomUUID(), user.id, productId(req.body?.product)],
  );
  if (!link) fail(409, "Affiliate belum tersedia untuk produk ini.");
  res.json(link);
});

merchandising.get("/affiliate/links", async (req, res) => {
  const user = await needUser(req);
  const [{ rows: links }, { rows: [summary] }, { rows: [pending] }] =
    await Promise.all([
      query(
        `SELECT l.id,p.id AS product_id,p.name,p.price,p.shop,p.gallery_ids[1] AS photo_id,
          p.active AND p.affiliate_enabled AS active,l.created_at,
          (SELECT count(*)::int FROM lapakserbada.affiliate_visits v WHERE v.link_id=l.id AND v.clicked_at>now()-interval '7 days') AS clicks
        FROM lapakserbada.affiliate_links l JOIN lapakserbada.products p ON p.id=l.product_id
        WHERE l.affiliate=$1 ORDER BY l.created_at DESC,p.name LIMIT 100`,
        [user.id],
      ),
      query(
        `SELECT COALESCE(sum(amount),0)::text AS earned FROM lapakserbada.wallet_transfers
        WHERE credit=$1 AND kind='affiliate_commission'`,
        ["user:" + user.id],
      ),
      query(
        `SELECT COALESCE(sum((c->>'amount')::bigint),0)::text AS pending, count(DISTINCT o.id)::int AS orders
        FROM lapakserbada.orders o,
        LATERAL jsonb_array_elements(COALESCE(o.financials->'commissions','[]'::jsonb)) AS c
        WHERE o.status='paid' AND o.completed_at IS NULL AND o.refund_status IS DISTINCT FROM 'confirmed'
          AND c->>'owner'=$1`,
        [user.id],
      ),
    ]);
  res.json({
    links,
    earned: summary.earned,
    pending: pending?.pending || "0",
    orders: pending?.orders || 0,
  });
});

merchandising.get("/affiliate/catalog", async (req, res) => {
  const user = await needUser(req);
  const q = clean(req.query.q, 80).replace(/[\\%_]/g, "\\$&");
  const pattern = q ? "%" + q + "%" : null;
  const { rows } = await query(
    `SELECT p.id,p.name,p.price,p.shop,p.category,p.sold,p.gallery_ids[1] AS photo_id
    FROM lapakserbada.products p
    WHERE p.active AND p.affiliate_enabled AND p.owner<>$1 AND p.stock>0
      AND ($2::text IS NULL OR p.name ILIKE $2 OR p.category ILIKE $2 OR p.shop ILIKE $2)
    ORDER BY p.sold DESC, p.id DESC LIMIT 24`,
    [user.id, pattern],
  );
  res.json({ products: rows });
});

export function currentFlashSlot() {
  const wibOffsetMs = 7 * 3600000;
  const wibNow = Date.now() + wibOffsetMs;
  const slotMs = 4 * 3600000; // 6 daily rotating slots (every 4 hours WIB)
  const slotIndex = Math.floor(wibNow / slotMs);
  const startsAt = new Date(slotIndex * slotMs - wibOffsetMs);
  const endsAt = new Date((slotIndex + 1) * slotMs - wibOffsetMs);
  const startHourWib = (slotIndex * 4) % 24;
  const endHourWib = (startHourWib + 4) % 24;
  const pad = (n) => String(n).padStart(2, "0");
  return {
    slotIndex,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    label: `${pad(startHourWib)}:00 - ${pad(endHourWib)}:00 WIB`,
  };
}

export function dailyFlashPrice(regularPrice, discountPct) {
  const pct = Math.min(70, Math.max(5, Number(discountPct || 15)));
  const promoPrice = Math.max(
    1000,
    Math.round((Number(regularPrice) * (100 - pct)) / 100 / 100) * 100,
  );
  return promoPrice < Number(regularPrice) ? promoPrice : null;
}

export async function currentOffers(ids = null) {
  const slot = currentFlashSlot();
  const [manualRes, autoRes] = await Promise.all([
    query(
      `SELECT f.id,f.product_id AS "productId",f.variant_id AS "variantId",v.options,v.photo_id AS "photoId",f.price,
        COALESCE(v.price,p.price) AS "regularPrice",f.quota,f.reserved,
        LEAST(f.quota-f.reserved,COALESCE(v.stock,p.stock)) AS remaining,
        f.ends_at AS "endsAt",p.name,p.shop
      FROM lapakserbada.flash_sales f JOIN lapakserbada.products p ON p.id=f.product_id
      LEFT JOIN lapakserbada.product_variants v ON v.id=f.variant_id AND v.product_id=p.id
      WHERE ($1::int[] IS NULL OR p.id=ANY($1)) AND p.active AND f.status='approved'
        AND ((f.variant_id IS NULL AND COALESCE(cardinality(p.variant_axes),0)=0) OR v.active)
        AND f.price<COALESCE(v.price,p.price) AND COALESCE(v.stock,p.stock)>0
        AND f.starts_at<=now() AND f.ends_at>now() AND f.reserved<f.quota
      ORDER BY f.ends_at,f.id LIMIT $2`,
      [ids, ids ? 2000 : 48],
    ),
    query(
      `SELECT p.id AS "productId", p.name, p.shop, p.price AS "regularPrice",
        p.stock, p.flash_sale_discount_pct AS "discountPct",
        p.gallery_ids[1] AS "photoId",
        md5($2::text || ':' || p.id::text) AS slot_rank
      FROM lapakserbada.products p
      JOIN lapakserbada.stores s ON s.owner=p.owner
      WHERE ($1::int[] IS NULL OR p.id=ANY($1))
        AND p.active AND p.stock > 0
        AND COALESCE(cardinality(p.variant_axes),0)=0
        AND s.status='approved' AND s.flash_sale_enabled = true
        AND p.flash_sale_opt_in = true
        AND NOT s.holiday_mode
      ORDER BY slot_rank ASC
      LIMIT $3`,
      [ids, String(slot.slotIndex), ids ? 200 : 12],
    ),
  ]);

  const seenProducts = new Set(manualRes.rows.map((r) => r.productId));
  const autoOffers = autoRes.rows
    .filter((row) => !seenProducts.has(row.productId))
    .map((row) => {
      const promoPrice = dailyFlashPrice(row.regularPrice, row.discountPct);
      if (promoPrice === null) return null;
      const quota = Math.min(Number(row.stock), 20);
      return {
        id: `daily-${slot.slotIndex}-${row.productId}`,
        productId: row.productId,
        variantId: null,
        options: null,
        photoId: null,
        price: promoPrice,
        regularPrice: Number(row.regularPrice),
        quota,
        reserved: 0,
        remaining: quota,
        endsAt: slot.endsAt,
        slotLabel: slot.label,
        name: row.name,
        shop: row.shop,
      };
    })
    .filter(Boolean);

  return [...manualRes.rows, ...autoOffers].slice(0, ids ? 2000 : 24);
}

merchandising.get("/flash-sale", async (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=30");
  const slot = currentFlashSlot();
  res.json({ offers: await currentOffers(), slot });
});

merchandising.get("/flash-sale/program", async (req, res) => {
  const user = await needUser(req);
  const {
    rows: [store],
  } = await query(
    "SELECT flash_sale_enabled FROM lapakserbada.stores WHERE owner=$1 AND status='approved'",
    [user.id],
  );
  if (!store) fail(403, "Toko belum aktif.");
  const { rows: products } = await query(
    `SELECT id, name, price, stock, flash_sale_opt_in, flash_sale_discount_pct
     FROM lapakserbada.products
     WHERE owner=$1 AND active AND stock > 0
     ORDER BY flash_sale_opt_in DESC, sold DESC, id DESC LIMIT 100`,
    [user.id],
  );
  res.json({ enabled: Boolean(store.flash_sale_enabled), products });
});

merchandising.post("/flash-sale/program", async (req, res) => {
  const user = await needUser(req);
  const { enabled, productId: pid, optIn, discountPct } = req.body || {};
  const {
    rows: [store],
  } = await query(
    "SELECT owner FROM lapakserbada.stores WHERE owner=$1 AND status='approved'",
    [user.id],
  );
  if (!store) fail(403, "Toko belum aktif.");
  if (typeof enabled === "boolean") {
    await query(
      "UPDATE lapakserbada.stores SET flash_sale_enabled=$2 WHERE owner=$1",
      [user.id, enabled],
    );
  }
  if (pid !== undefined) {
    const id = productId(pid);
    const pct = Math.min(70, Math.max(5, Math.trunc(Number(discountPct || 15))));
    await query(
      "UPDATE lapakserbada.products SET flash_sale_opt_in=$3, flash_sale_discount_pct=$4 WHERE id=$1 AND owner=$2",
      [id, user.id, Boolean(optIn), pct],
    );
  }
  res.json({ ok: true });
});

merchandising.get("/flash-sale/manage", async (req, res) => {
  const user = await needUser(req);
  const { rows } = await query(
    `SELECT f.id,f.product_id,f.price,f.quota,f.reserved,f.status,f.starts_at,f.ends_at,
      p.name,p.shop,v.options,COALESCE(v.price,p.price) AS regular_price,COALESCE(v.stock,p.stock) AS current_stock
    FROM lapakserbada.flash_sales f JOIN lapakserbada.products p ON p.id=f.product_id
    LEFT JOIN lapakserbada.product_variants v ON v.id=f.variant_id
    WHERE p.owner=$1 OR $2 ORDER BY (f.status='requested') DESC,f.created_at DESC LIMIT 100`,
    [user.id, user.role === "admin"],
  );
  res.json({ requests: rows });
});

merchandising.post("/flash-sale/:id/cancel", async (req, res) => {
  const user = await needUser(req);
  const id = req.params.id;
  if (!uuid.test(id)) fail(404, "Pengajuan tidak ditemukan.");
  const { rowCount } = await query(
    `DELETE FROM lapakserbada.flash_sales f
    USING lapakserbada.products p
    WHERE f.id=$1 AND p.id=f.product_id AND (p.owner=$2 OR $3) AND f.status='requested'`,
    [id, user.id, user.role === "admin"],
  );
  if (!rowCount) fail(409, "Pengajuan sudah diproses atau tidak ditemukan.");
  res.json({ ok: true });
});

merchandising.post("/flash-sale", async (req, res) => {
  const user = await needUser(req);
  const { product, variantId = null, price, quota } = req.body || {};
  const id = productId(product);
  if (
    (variantId && !uuid.test(variantId)) ||
    !Number.isSafeInteger(price) ||
    price < 1 ||
    price > 100000000 ||
    !Number.isSafeInteger(quota) ||
    quota < 1 ||
    quota > 100000
  )
    fail(400, "Periksa harga dan kuota Flash Sale.");
  await limit("flash-sale:" + user.id, 20, 60);
  await transaction(async (client) => {
    const {
      rows: [item],
    } = await client.query(
      `SELECT COALESCE(v.price,p.price) AS price,COALESCE(v.stock,p.stock) AS stock
      FROM lapakserbada.products p LEFT JOIN lapakserbada.product_variants v ON v.id=$3 AND v.product_id=p.id AND v.active
      WHERE p.id=$1 AND p.owner=$2 AND p.active AND (($3::uuid IS NULL AND cardinality(p.variant_axes)=0) OR v.id IS NOT NULL)
      FOR UPDATE OF p`,
      [id, user.id, variantId],
    );
    if (!item || price >= item.price || quota > item.stock)
      fail(
        400,
        "Pilih produk aktif, harga lebih rendah, dan kuota sesuai stok.",
      );
    const { rowCount } = await client.query(
      `SELECT 1 FROM lapakserbada.flash_sales WHERE product_id=$1 AND variant_id IS NOT DISTINCT FROM $2::uuid AND status='requested'`,
      [id, variantId],
    );
    if (rowCount)
      fail(409, "Produk ini sudah memiliki pengajuan yang sedang ditinjau.");
    await client.query(
      "INSERT INTO lapakserbada.flash_sales(id,product_id,variant_id,price,quota) VALUES($1,$2,$3,$4,$5)",
      [randomUUID(), id, variantId, price, quota],
    );
  });
  res.status(201).json({ ok: true });
});

merchandising.post("/flash-sale/:id/decision", async (req, res) => {
  await needUser(req, "admin");
  const id = req.params.id;
  const { status, startsAt, endsAt } = req.body || {};
  const start = Date.parse(startsAt),
    end = Date.parse(endsAt);
  if (
    !uuid.test(id) ||
    !["approved", "rejected"].includes(status) ||
    (status === "approved" &&
      (!Number.isFinite(start) ||
        !Number.isFinite(end) ||
        end <= Date.now() ||
        end <= start))
  )
    fail(400, "Periksa keputusan dan jadwal Flash Sale.");
  await transaction(async (client) => {
    const {
      rows: [item],
    } = await client.query(
      `SELECT f.*,p.owner,p.name AS product_name,p.active,COALESCE(v.price,p.price) AS current_price,COALESCE(v.stock,p.stock) AS current_stock,
        ((f.variant_id IS NULL AND cardinality(p.variant_axes)=0) OR COALESCE(v.active,false)) AS selectable
      FROM lapakserbada.flash_sales f JOIN lapakserbada.products p ON p.id=f.product_id
      LEFT JOIN lapakserbada.product_variants v ON v.id=f.variant_id
      WHERE f.id=$1 AND (f.status='requested' OR ($2='rejected' AND f.status='approved')) FOR UPDATE OF p,f`,
      [id, status],
    );
    if (!item) fail(404, "Pengajuan Flash Sale tidak ditemukan.");
    if (status === "approved") {
      if (
        !item.active ||
        !item.selectable ||
        item.price >= item.current_price ||
        item.quota > item.current_stock
      )
        fail(
          409,
          "Produk, harga, atau stok berubah. Minta seller mengajukan kembali.",
        );
      const overlap = await client.query(
        `SELECT 1 FROM lapakserbada.flash_sales WHERE product_id=$1 AND variant_id IS NOT DISTINCT FROM $2::uuid
        AND status='approved' AND starts_at < $4 AND ends_at > $3`,
        [item.product_id, item.variant_id, new Date(start), new Date(end)],
      );
      if (overlap.rowCount)
        fail(409, "Jadwal bertabrakan dengan Flash Sale lainnya.");
    }
    await client.query(
      "UPDATE lapakserbada.flash_sales SET status=$2,starts_at=$3,ends_at=$4 WHERE id=$1",
      [
        id,
        status,
        status === "approved" ? new Date(start) : null,
        status === "approved" ? new Date(end) : null,
      ],
    );
    await notify(
      client,
      item.owner,
      `flash-sale:${id}:${status}`,
      status === "approved"
        ? `Pengajuan Flash Sale untuk ${item.product_name} disetujui.`
        : `Pengajuan Flash Sale untuk ${item.product_name} ditolak / diakhiri.`,
    );
  });
  res.json({ ok: true });
});

export function startActivityCleanup() {
  setInterval(async () => {
    try {
      await query(
        "DELETE FROM lapakserbada.catalog_activity WHERE created_at<now()-interval '90 days'",
      );
      await query(
        "DELETE FROM lapakserbada.affiliate_visits WHERE clicked_at<now()-interval '7 days'",
      );
    } catch (error) {
      console.error("Pembersihan aktivitas katalog:", error.code || error.name);
    }
  }, 3600000).unref();
}
