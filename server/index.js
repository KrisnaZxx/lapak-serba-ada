import express from "express";
import sharp from "sharp";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { catalog, db, notify, query, transaction } from "./db.js";
import { auth } from "./auth.js";
import {
  checkout,
  shippingAddress,
  startReconciliation,
  startShipmentTracking,
} from "./checkout.js";
import { addressWithRegion, regionOptions, searchRegions } from "./regions.js";
import { putObject, readPhoto, savePhoto, storageConfigured } from "./storage.js";
import { vouchers } from "./vouchers.js";
import { support } from "./support.js";
import { chat } from "./chat.js";
import { startWhatsAppNotifications, whatsapp } from "./whatsapp.js";
import { randomUUID } from "node:crypto";
import { clean, fail, limit, needUser, sessionUser } from "./security.js";
import { avatarImage, productImageSize, validPhoto } from "./images.js";
import {
  galleryPhoto,
  productDrafts,
  productId,
  uuid,
  withProductDetails,
} from "./products.js";
import {
  currentOffers,
  homeProducts,
  merchandising,
  startActivityCleanup,
} from "./merchandising.js";
import { startOrderCompletion } from "./order-settlement.js";
import { startWalletChecks, wallet } from "./wallet.js";
import { handleMeloWebhook, ppob, startPpobChecks } from "./ppob.js";
import {
  categoriesApi,
  listCategories,
  normalizeCategory,
  resolveOrCreateCategory,
} from "./categories.js";

const hasDatabaseConfig = Boolean(
  process.env.DATABASE_URL ||
  (process.env.DB_HOST &&
    process.env.DB_USER &&
    process.env.DB_PASSWORD &&
    process.env.DB_NAME),
);
if (
  !hasDatabaseConfig ||
  !process.env.AUTH_SECRET ||
  !process.env.PUBLIC_ORIGIN
)
  throw new Error("Konfigurasi backend belum lengkap.");
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", "loopback");
const webhookPaths = new Set([
  "/checkout/webhook/midtrans",
  "/checkout/webhook/ongkirhub",
  "/ppob/webhook",
  "/h2h-weebhook",
]);
app.use(
  "/api",
  express.json({
    limit: "96kb",
    verify(req, _res, bytes) {
      if (webhookPaths.has(req.path)) req.rawBody = bytes;
    },
  }),
  (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (
      !["GET", "HEAD"].includes(req.method) &&
      !webhookPaths.has(req.path) &&
      req.headers.origin !== process.env.PUBLIC_ORIGIN
    )
      return res
        .status(403)
        .json({ error: "Permintaan lintas situs ditolak." });
    next();
  },
);
app.get("/api/health", async (_req, res) => {
  await query("SELECT 1 FROM lapakserbada.products LIMIT 1");
  res.json({ ok: true, database: true });
});
app.get("/api/regions", (req, res) => {
  const parent = req.query.parent ?? "";
  if (
    typeof parent !== "string" ||
    (parent && !/^\d{2}(?:\.\d{2}){0,2}$/.test(parent))
  )
    fail(400, "Kode wilayah tidak valid.");
  res
    .set("Cache-Control", "public, max-age=86400")
    .json({ regions: regionOptions(parent) });
});
app.get("/api/regions/search", (req, res) => {
  const q = clean(req.query.q, 80);
  res
    .set("Cache-Control", "public, max-age=3600")
    .json({ regions: searchRegions(q, 12) });
});
app.get("/api/catalog/suggest", async (req, res) => {
  const raw = clean(req.query.q, 80);
  const escaped = raw.replace(/[\\%_]/g, "\\$&");
  if (raw.length < 2) return res.json({ products: [], categories: [], stores: [] });
  const pattern = "%" + escaped + "%";
  const prefix = escaped + "%";
  const [{ rows: prodRows }, { rows: catRows }, { rows: storeRows }] =
    await Promise.all([
      query(
        `SELECT id,name,shop,price,gallery_ids[1] AS "photoId"
        FROM lapakserbada.products
        WHERE active AND (name ILIKE $1 OR category ILIKE $1)
        ORDER BY CASE WHEN name ILIKE $2 THEN 0 ELSE 1 END, (stock > 0) DESC, sold DESC, id DESC
        LIMIT 5`,
        [pattern, prefix],
      ),
      query(
        `SELECT category AS name, count(*)::int AS count
        FROM lapakserbada.products
        WHERE active AND category ILIKE $1
        GROUP BY category ORDER BY count DESC, category LIMIT 4`,
        [pattern],
      ),
      query(
        `SELECT name, sender->'location'->>'city' AS city
        FROM lapakserbada.stores
        WHERE status='approved' AND name ILIKE $1
        ORDER BY CASE WHEN name ILIKE $2 THEN 0 ELSE 1 END, name LIMIT 3`,
        [pattern, prefix],
      ),
    ]);
  res.json({ products: prodRows, categories: catRows, stores: storeRows });
});
app.get("/api/catalog/home", homeProducts);
app.get("/api/catalog/categories", (req, res, next) => {
  res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
  return listCategories(req, res, next);
});
app.get("/api/catalog/products/:id/photos/:photoId", galleryPhoto);
app.get("/api/catalog/products/:id", async (req, res) => {
  const id = productId(req.params.id);
  const [product] = await db
    .select()
    .from(catalog)
    .where(and(eq(catalog.id, id), eq(catalog.active, true)));
  if (!product) fail(404, "Produk tidak ditemukan.");
  const user = await sessionUser(req);
  const [[detail], offers, metaRes, voucherRes, relatedRes] = await Promise.all([
    withProductDetails([product]),
    currentOffers([id]),
    query(
      `SELECT p.owner, p.weight_grams AS "weightGrams",
        s.sender->'location'->>'city' AS "storeCity",
        sp.id AS "storeAvatarId",
        (SELECT count(*)::int FROM lapakserbada.products sp2 WHERE sp2.owner=p.owner AND sp2.active) AS "storeProductCount",
        (SELECT round(avg(CASE WHEN sp2.rating ~ '^[0-5]([.][0-9]+)?$' THEN NULLIF(sp2.rating::numeric,0) END),1)
         FROM lapakserbada.products sp2 WHERE sp2.owner=p.owner AND sp2.active) AS "storeRating"
      FROM lapakserbada.products p
      LEFT JOIN lapakserbada.stores s ON s.owner=p.owner
      LEFT JOIN lapakserbada.store_photos sp ON sp.owner=p.owner
      WHERE p.id=$1`,
      [id],
    ),
    query(
      `SELECT v.code, v.kind, v.value, v.minimum, v.max_discount AS "maxDiscount",
        v.ends_at AS "endsAt", (v.owner IS NOT NULL) AS "storeVoucher"
      FROM lapakserbada.vouchers v
      JOIN lapakserbada.products p ON p.id=$1
      WHERE v.active AND v.starts_at <= now() AND v.ends_at > now()
        AND (v.owner IS NULL OR v.owner = p.owner)
        AND (v.product_id IS NULL OR v.product_id = p.id)
        AND (v.category IS NULL OR v.category = p.category)
        AND (SELECT count(*) FROM lapakserbada.payments pay WHERE pay.voucher_id=v.id AND pay.status IN ('pending','paid')) < v.quota
      ORDER BY (v.owner IS NOT NULL) DESC, v.value DESC LIMIT 6`,
      [id],
    ),
    query(
      `SELECT p.id, p.name, p.shop, p.category, p.price, p.old_price AS "oldPrice",
        p.rating, p.sold, p.stock, p.gallery_ids[1] AS "photoId",
        s.sender->'location'->>'city' AS city
      FROM lapakserbada.products p LEFT JOIN lapakserbada.stores s ON s.owner=p.owner
      WHERE p.active AND p.shop=$1 AND p.id<>$2
      ORDER BY (p.stock > 0) DESC, p.sold DESC, p.id DESC LIMIT 6`,
      [product.shop, id],
    ),
  ]);
  const meta = metaRes.rows[0] || {};
  res.json({
    product: {
      ...detail,
      offers,
      weightGrams: meta.weightGrams || 500,
      storeCity: meta.storeCity || "",
      storeAvatarId: meta.storeAvatarId || null,
      storeRating: meta.storeRating || null,
      storeProductCount: meta.storeProductCount || 0,
      isOwner: Boolean(user && meta.owner && user.id === meta.owner),
      vouchers: voucherRes.rows,
      related: relatedRes.rows,
    },
  });
});
app.get("/api/catalog", async (req, res) => {
  const rawIds = clean(req.query.ids, 600);
  if (rawIds) {
    const idList = [
      ...new Set(
        rawIds
          .split(",")
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0 && n <= 2147483647),
      ),
    ].slice(0, 100);
    if (!idList.length) return res.json({ products: [], hasMore: false });
    const items = await db
      .select()
      .from(catalog)
      .where(and(eq(catalog.active, true), inArray(catalog.id, idList)));
    return res.json({ products: items, hasMore: false });
  }
  const search = clean(req.query.q, 100).replace(/[\\%_]/g, "\\$&");
  const store = clean(req.query.store, 60);
  const category = clean(req.query.category, 35);
  const location = clean(req.query.location, 60);
  const rating = Number(req.query.rating || 0);
  if (![0, 4, 4.5, 5].includes(rating)) fail(400, "Filter rating tidak valid.");
  const minText = clean(req.query.minPrice, 12),
    maxText = clean(req.query.maxPrice, 12);
  const minPrice = minText ? Number(minText) : null,
    maxPrice = maxText ? Number(maxText) : null;
  if (
    (minPrice !== null &&
      (!Number.isSafeInteger(minPrice) ||
        minPrice < 0 ||
        minPrice > 100000000)) ||
    (maxPrice !== null &&
      (!Number.isSafeInteger(maxPrice) ||
        maxPrice < 0 ||
        maxPrice > 100000000)) ||
    (minPrice !== null && maxPrice !== null && minPrice > maxPrice)
  )
    fail(400, "Rentang harga tidak valid.");
  const ids = clean(req.query.ids, 2000);
  if (ids) {
    const selected = [...new Set(ids.split(",").map(Number))];
    if (
      selected.length > 200 ||
      selected.some((id) => !Number.isInteger(id) || id < 1 || id > 2147483647)
    )
      fail(400, "ID produk tidak valid.");
    const products = await db
      .select()
      .from(catalog)
      .where(and(eq(catalog.active, true), inArray(catalog.id, selected)));
    if (req.query.details !== "1")
      return res.json({ products, hasMore: false });
    const [details, offers] = await Promise.all([
      withProductDetails(products),
      currentOffers(selected),
    ]);
    const byProduct = Map.groupBy(offers, ({ productId }) => productId);
    return res.json({
      products: details.map((product) => ({
        ...product,
        offers: byProduct.get(product.id) || [],
      })),
      hasMore: false,
    });
  }
  const offset = Number(req.query.offset || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000)
    fail(400, "Halaman tidak valid.");
  const inStock = req.query.inStock === "1";
  const sorting =
    req.query.sort === "lowest"
      ? asc(catalog.price)
      : req.query.sort === "highest"
        ? desc(catalog.price)
        : req.query.sort === "bestselling"
          ? sql`(${catalog.stock} > 0) DESC, ${catalog.sold} DESC, ${catalog.id} DESC`
          : req.query.sort === "newest"
            ? sql`(${catalog.stock} > 0) DESC, ${catalog.id} DESC`
            : req.query.sort === "rating"
              ? sql`(${catalog.stock} > 0) DESC, (CASE WHEN ${catalog.rating} ~ '^[0-5]([.][0-9]+)?$' THEN ${catalog.rating}::numeric ELSE 0 END) DESC, ${catalog.sold} DESC`
              : search
                ? sql`CASE WHEN ${catalog.name} ILIKE ${search} THEN 0 WHEN ${catalog.name} ILIKE ${search + "%"} THEN 1 WHEN ${catalog.name} ILIKE ${"%" + search + "%"} THEN 2 WHEN ${catalog.category} ILIKE ${"%" + search + "%"} OR ${catalog.shop} ILIKE ${"%" + search + "%"} THEN 3 ELSE 4 END, (${catalog.stock} > 0) DESC, ${catalog.sold} DESC`
                : sql`(${catalog.stock} > 0) DESC, ${catalog.sold} DESC, (CASE WHEN ${catalog.rating} ~ '^[0-5]([.][0-9]+)?$' THEN ${catalog.rating}::numeric ELSE 0 END) DESC, ${catalog.id} DESC`;
  const pageSize = 12;
  const products = await db
    .select()
    .from(catalog)
    .where(
      and(
        eq(catalog.active, true),
        inStock ? sql`${catalog.stock} > 0` : undefined,
        store ? eq(catalog.shop, store) : undefined,
        category ? eq(catalog.category, category) : undefined,
        minPrice !== null ? gte(catalog.price, minPrice) : undefined,
        maxPrice !== null ? lte(catalog.price, maxPrice) : undefined,
        rating
          ? sql`(CASE WHEN ${catalog.rating} ~ '^[0-5]([.][0-9]+)?$' THEN ${catalog.rating}::numeric END) >= ${rating}`
          : undefined,
        location
          ? sql`EXISTS (SELECT 1 FROM lapakserbada.stores s WHERE s.owner="products".owner
      AND (s.sender->'location'->>'city' ILIKE ${location} OR s.sender->'location'->>'province' ILIKE ${location}))`
          : undefined,
        search
          ? or(
              ilike(catalog.name, "%" + search + "%"),
              ilike(catalog.shop, "%" + search + "%"),
              ilike(catalog.category, "%" + search + "%"),
              ilike(catalog.description, "%" + search + "%"),
              sql`EXISTS (SELECT 1 FROM unnest("products".tags) AS t WHERE t ILIKE ${"%" + search + "%"})`,
            )
          : undefined,
      ),
    )
    .orderBy(sorting, desc(catalog.id))
    .limit(pageSize + 1)
    .offset(offset);
  const sliced = products.slice(0, pageSize);
  const pageIds = sliced.map(({ id }) => id);
  const [cityRes, flashOffers] = pageIds.length
    ? await Promise.all([
        query(
          `SELECT p.id, s.sender->'location'->>'city' AS city
          FROM lapakserbada.products p LEFT JOIN lapakserbada.stores s ON s.owner=p.owner
          WHERE p.id=ANY($1::int[])`,
          [pageIds],
        ),
        currentOffers(pageIds),
      ])
    : [{ rows: [] }, []];
  const cityById = new Map(cityRes.rows.map(({ id, city }) => [id, city || ""]));
  const flashById = new Map();
  for (const offer of flashOffers) {
    const prev = flashById.get(offer.productId);
    if (!prev || offer.price < prev.price) flashById.set(offer.productId, offer);
  }
  res.json({
    products: sliced.map((product) => {
      const flash = flashById.get(product.id);
      return {
        ...product,
        city: cityById.get(product.id) || "",
        ...(flash
          ? {
              flashPrice: flash.price,
              flashOldPrice: flash.regularPrice,
              flashEndsAt: flash.endsAt,
            }
          : {}),
      };
    }),
    hasMore: products.length > pageSize,
  });
});
app.get("/api/catalog/stores", async (req, res) => {
  const search = clean(req.query.q, 100).replace(/[\\%_]/g, "\\$&");
  const term = search ? "%" + search + "%" : null;
  const location = clean(req.query.location, 60) || null;
  const rating = Number(req.query.rating || 0);
  if (![0, 4, 4.5, 5].includes(rating)) fail(400, "Filter rating tidak valid.");
  const { rows } = await query(
    `SELECT s.name,s.description,s.sender->'location'->>'city' AS city,sp.id AS avatar_id,
      count(p.id)::int AS product_count,round(avg(CASE WHEN p.rating ~ '^[0-5]([.][0-9]+)?$' THEN NULLIF(p.rating::numeric,0) END),1) AS rating
    FROM lapakserbada.stores s
    LEFT JOIN lapakserbada.store_photos sp ON sp.owner=s.owner
    LEFT JOIN lapakserbada.products p ON p.owner=s.owner AND p.active
     WHERE s.status='approved' AND ($1::text IS NULL OR s.name ILIKE $1 OR s.description ILIKE $1 OR EXISTS (
       SELECT 1 FROM lapakserbada.products p_match WHERE p_match.owner=s.owner AND p_match.active AND p_match.name ILIKE $1))
       AND ($3::text IS NULL OR s.sender->'location'->>'city' ILIKE $3 OR s.sender->'location'->>'province' ILIKE $3)
      GROUP BY s.owner,s.name,s.description,sp.id
      HAVING $4::numeric=0 OR avg(CASE WHEN p.rating ~ '^[0-5]([.][0-9]+)?$' THEN NULLIF(p.rating::numeric,0) END)>=$4
     ORDER BY CASE WHEN $2::boolean THEN 0 WHEN s.name ILIKE $1 THEN 0 ELSE 1 END,
        CASE WHEN NOT $2::boolean THEN count(p.id) END DESC,s.name LIMIT 50`,
    [term, req.query.sort === "name", location, rating],
  );
  res.json({ stores: rows });
});
app.get("/api/catalog/locations", async (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
  const { rows } =
    await query(`SELECT DISTINCT s.sender->'location'->>'city' AS city FROM lapakserbada.stores s
    WHERE s.status='approved' AND NULLIF(s.sender->'location'->>'city','') IS NOT NULL ORDER BY city LIMIT 100`);
  res.json({ locations: rows.map(({ city }) => city) });
});

async function computeDHash(buffer) {
  const pixels = await sharp(buffer)
    .rotate()
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer();
  let hex = "";
  let nibble = 0;
  let bits = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = pixels[y * 9 + x];
      const right = pixels[y * 9 + x + 1];
      nibble = (nibble << 1) | (left > right ? 1 : 0);
      bits++;
      if (bits === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bits = 0;
      }
    }
  }
  return hex;
}

function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

let visionModelsCache = { expires: 0, models: [] };
async function getVisionModels(aiUrl) {
  const defaults = [
    process.env.AI_VISION_MODEL,
    "openrouter/free",
    "google/gemma-4-26b-a4b-it:free",
    "google/gemma-4-31b-it:free",
    "nvidia/nemotron-3.5-super-vl:free",
    "meta/muse-ember-1.1:free",
  ].filter(Boolean);
  if (visionModelsCache.expires > Date.now() && visionModelsCache.models.length) {
    return [...new Set([...defaults, ...visionModelsCache.models])];
  }
  try {
    const res = await fetch(aiUrl + "/models", {
      headers: { Authorization: "Bearer " + process.env.AI_API_KEY },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const discovered = (data?.data || [])
        .filter(
          (m) =>
            typeof m?.id === "string" &&
            m.id.endsWith(":free") &&
            (m.architecture?.input_modalities || []).includes("image"),
        )
        .map((m) => m.id)
        .slice(0, 6);
      visionModelsCache = { expires: Date.now() + 6 * 3600000, models: discovered };
      return [...new Set([...defaults, ...discovered])];
    }
  } catch {}
  return [...new Set(defaults)];
}

const synonymMap = {
  sepatu: ["shoes", "sneakers", "footwear"],
  shoes: ["sepatu", "sneakers"],
  sandal: ["sandals", "slippers"],
  sandals: ["sandal"],
  tas: ["bag", "backpack", "tote"],
  ransel: ["backpack", "tas"],
  backpack: ["ransel", "tas"],
  jam: ["watch", "jam tangan"],
  watch: ["jam", "jam tangan"],
  hp: ["smartphone", "phone", "handphone", "galaxy", "redmi", "oppo", "vivo", "realme"],
  handphone: ["smartphone", "phone", "hp"],
  smartphone: ["handphone", "phone", "hp"],
  kaos: ["t-shirt", "tshirt", "shirt", "baju"],
  baju: ["shirt", "t-shirt", "pakaian"],
  shirt: ["baju", "kaos", "kemeja"],
  parfum: ["perfume", "fragrance"],
  perfume: ["parfum"],
  sabuk: ["belt", "ikat pinggang"],
  belt: ["sabuk", "ikat pinggang"],
  headphone: ["headset", "earphone", "audio"],
  earphone: ["headphone", "earbuds", "tws"],
};

app.post(
  "/api/catalog/image-search",
  async (req, _res, next) => {
    await limit("image-search:" + req.ip, 20, 15);
    next();
  },
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "6mb",
    inflate: false,
  }),
  async (req, res) => {
    if (!validPhoto(req.headers["content-type"], req.body))
      fail(400, "Unggah foto JPG, PNG, atau WebP yang valid.");
    const [compressed, queryHash, catRes, sampleRes, hashRowsRes] =
      await Promise.all([
        sharp(req.body)
          .rotate()
          .resize(512, 512, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer()
          .catch(() =>
            fail(400, "Foto tidak dapat diproses atau terlalu besar."),
          ),
        computeDHash(req.body).catch(() => null),
        query(
          "SELECT DISTINCT category FROM lapakserbada.products WHERE active ORDER BY category LIMIT 60",
        ),
        query(
          "SELECT name, category FROM lapakserbada.products WHERE active ORDER BY sold DESC, id DESC LIMIT 30",
        ),
        query(
          "SELECT id, image_hash FROM lapakserbada.products WHERE active AND image_hash IS NOT NULL",
        ),
      ]);
    const dataUrl = "data:image/jpeg;base64," + compressed.toString("base64");
    const knownCategories = catRes.rows.map((r) => r.category).filter(Boolean);
    const sampleNames = sampleRes.rows.map((r) => r.name).slice(0, 20);

    // Exact / near-identical visual match via 64-bit perceptual dHash
    const visualMatches = queryHash
      ? hashRowsRes.rows
          .map((r) => ({ id: r.id, dist: hammingHex(queryHash, r.image_hash) }))
          .filter((r) => r.dist <= 2)
          .sort((a, b) => a.dist - b.dist)
          .slice(0, 6)
      : [];
    let exactProducts = [];
    if (visualMatches.length) {
      const ids = visualMatches.map((m) => m.id);
      const { rows } = await query(
        `SELECT p.id, p.name, p.shop, p.category, p.price, p.old_price AS "oldPrice",
          p.rating, p.sold, p.stock, p.gallery_ids[1] AS "photoId",
          s.sender->'location'->>'city' AS city
        FROM lapakserbada.products p
        LEFT JOIN lapakserbada.stores s ON s.owner=p.owner
        WHERE p.id=ANY($1::int[]) AND p.active`,
        [ids],
      );
      const byId = new Map(rows.map((r) => [r.id, r]));
      exactProducts = ids.map((id) => byId.get(id)).filter(Boolean);
    }

    let parsed = null;
    if (process.env.AI_API_KEY) {
      const aiUrl = (
        process.env.AI_BASE_URL || "https://openrouter.ai/api/v1"
      ).replace(/\/$/, "");
      const models = (await getVisionModels(aiUrl)).slice(0, 4);
      const prompt =
        "Identifikasi objek atau produk utama pada gambar ini untuk pencarian katalog e-commerce. " +
        'Balas HANYA JSON valid tanpa markdown dengan format {"query":"nama objek singkat","keywords":["kata1","kata2","kata3"],"category":"nama kategori dari daftar ATAU string kosong jika bukan produk di daftar"}. ' +
        "PENTING: Jika gambar bukan produk yang sesuai dengan kategori di daftar (misalnya hewan, orang, pemandangan, meme), WAJIB isi category dengan string kosong \"\". " +
        "Daftar kategori: " +
        JSON.stringify(knownCategories) +
        ". Contoh produk di katalog: " +
        JSON.stringify(sampleNames);

      for (const model of models) {
        const response = await fetch(aiUrl + "/chat/completions", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + process.env.AI_API_KEY,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(16000),
          body: JSON.stringify({
            model,
            max_tokens: 900,
            temperature: 0.1,
            reasoning: { enabled: false },
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: prompt },
                  { type: "image_url", image_url: { url: dataUrl } },
                ],
              },
            ],
          }),
        }).catch(() => null);
        if (!response?.ok) continue;
        const body = await response.json().catch(() => null);
        const rawText = String(body?.choices?.[0]?.message?.content || "").trim();
        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (!jsonMatch) continue;
        try {
          const candidate = JSON.parse(jsonMatch[0]);
          if (candidate && (candidate.query || Array.isArray(candidate.keywords))) {
            parsed = candidate;
            break;
          }
        } catch {}
      }
    }

    const baseWords = parsed
      ? [
          ...(Array.isArray(parsed.keywords) ? parsed.keywords : []),
          ...(typeof parsed.query === "string" ? parsed.query.split(/\s+/) : []),
        ]
      : String(req.get("X-Image-Hint") || "")
          .replace(/\.[a-z0-9]{2,5}$/i, "")
          .split(/[^a-zA-Z0-9]+/);

    const stopWords = new Set([
      "img",
      "image",
      "photo",
      "foto",
      "pic",
      "screenshot",
      "whatsapp",
      "media",
      "dan",
      "yang",
      "untuk",
      "dengan",
      "the",
      "and",
      "for",
    ]);
    const cleaned = baseWords
      .map((w) => clean(String(w || ""), 32).toLowerCase())
      .filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !stopWords.has(w));
    const displayKeywords = [...new Set(cleaned)].slice(0, 6);
    const expanded = new Set(displayKeywords);
    for (const w of displayKeywords) {
      for (const syn of synonymMap[w] || []) expanded.add(syn);
    }
    const searchTokens = [...expanded].slice(0, 12);

    const matchedCategory =
      knownCategories.find(
        (c) =>
          c.toLowerCase() ===
          clean(String(parsed?.category || ""), 40).toLowerCase(),
      ) || "";
    const displayQuery =
      clean(String(parsed?.query || ""), 60) ||
      displayKeywords.slice(0, 3).join(" ") ||
      matchedCategory ||
      "Produk serupa";

    const patterns = searchTokens.map(
      (k) => "%" + k.replace(/[\\%_]/g, "\\$&") + "%",
    );
    let products = [];
    if (patterns.length) {
      const { rows } = await query(
        `SELECT p.id, p.name, p.shop, p.category, p.price, p.old_price AS "oldPrice",
          p.rating, p.sold, p.stock, p.gallery_ids[1] AS "photoId",
          s.sender->'location'->>'city' AS city,
          (
            COALESCE((SELECT sum(4) FROM unnest($1::text[]) pat WHERE p.name ILIKE pat), 0) +
            COALESCE((SELECT sum(2) FROM unnest($1::text[]) pat WHERE p.category ILIKE pat OR p.shop ILIKE pat), 0) +
            COALESCE((SELECT sum(1) FROM unnest($1::text[]) pat WHERE p.description ILIKE pat), 0) +
            CASE WHEN $2 <> '' AND p.category = $2 THEN 3 ELSE 0 END
          )::int AS match_score
        FROM lapakserbada.products p
        LEFT JOIN lapakserbada.stores s ON s.owner=p.owner
        WHERE p.active AND (
          p.name ILIKE ANY($1::text[])
          OR p.description ILIKE ANY($1::text[])
          OR p.category ILIKE ANY($1::text[])
          OR p.shop ILIKE ANY($1::text[])
          OR ($2 <> '' AND p.category = $2)
        )
        ORDER BY match_score DESC, (p.stock > 0) DESC, p.sold DESC, p.id DESC
        LIMIT 24`,
        [patterns, matchedCategory],
      );
      products = rows;
    }
    if (!products.length && matchedCategory) {
      const { rows } = await query(
        `SELECT p.id, p.name, p.shop, p.category, p.price, p.old_price AS "oldPrice",
          p.rating, p.sold, p.stock, p.gallery_ids[1] AS "photoId",
          s.sender->'location'->>'city' AS city
        FROM lapakserbada.products p
        LEFT JOIN lapakserbada.stores s ON s.owner=p.owner
        WHERE p.active AND p.category=$1
        ORDER BY (p.stock > 0) DESC, p.sold DESC, p.id DESC
        LIMIT 24`,
        [matchedCategory],
      );
      products = rows;
    }
    let isFallback = false;
    if (!products.length && !exactProducts.length) {
      isFallback = true;
      const { rows } = await query(
        `SELECT DISTINCT ON (p.category) p.id, p.name, p.shop, p.category, p.price, p.old_price AS "oldPrice",
          p.rating, p.sold, p.stock, p.gallery_ids[1] AS "photoId",
          s.sender->'location'->>'city' AS city
        FROM lapakserbada.products p
        LEFT JOIN lapakserbada.stores s ON s.owner=p.owner
        WHERE p.active AND p.stock > 0
        ORDER BY p.category, p.sold DESC, p.id DESC
        LIMIT 12`,
      );
      products = rows;
    }
    const merged = [];
    const seen = new Set();
    for (const item of [...exactProducts, ...products]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    const finalQuery =
      exactProducts.length && displayQuery === "Produk serupa"
        ? exactProducts[0].name
        : displayQuery;
    res.set("Cache-Control", "no-store");
    res.json({
      query: finalQuery,
      keywords: displayKeywords,
      category: matchedCategory || exactProducts[0]?.category || "",
      fallback: isFallback,
      products: merged.slice(0, 24),
    });
  },
);
app.get("/api/catalog/store", async (req, res) => {
  const name = clean(req.query.name, 60);
  if (!name) fail(404, "Toko tidak ditemukan.");
  const {
    rows: [store],
  } = await query(
    `SELECT s.owner, s.name, s.description, sp.id AS avatar_id,
      s.sender->'location'->>'city' AS city,
      s.sender->'location'->>'province' AS province,
      count(p.id)::int AS product_count,
      COALESCE(sum(p.sold),0)::int AS total_sold,
      round(avg(CASE WHEN p.rating ~ '^[0-5]([.][0-9]+)?$' THEN NULLIF(p.rating::numeric,0) END),1) AS rating
    FROM lapakserbada.stores s
    LEFT JOIN lapakserbada.store_photos sp ON sp.owner=s.owner
    LEFT JOIN lapakserbada.products p ON p.owner=s.owner AND p.active
    WHERE s.name=$1 AND s.status='approved'
    GROUP BY s.owner, s.name, s.description, sp.id`,
    [name],
  );
  if (!store) fail(404, "Toko tidak ditemukan.");
  const [{ rows: categories }, { rows: storeVouchers }] = await Promise.all([
    query(
      `SELECT category AS name, count(*)::int AS count
      FROM lapakserbada.products
      WHERE owner=$1 AND active
      GROUP BY category ORDER BY count DESC, category`,
      [store.owner],
    ),
    query(
      `SELECT v.code, v.kind, v.value, v.minimum, v.max_discount AS "maxDiscount", v.ends_at AS "endsAt"
      FROM lapakserbada.vouchers v
      WHERE v.owner=$1 AND v.active AND v.starts_at <= now() AND v.ends_at > now()
        AND (SELECT count(*) FROM lapakserbada.payments pay WHERE pay.voucher_id=v.id AND pay.status IN ('pending','paid')) < v.quota
      ORDER BY v.value DESC LIMIT 6`,
      [store.owner],
    ),
  ]);
  const { owner: _owner, ...publicStore } = store;
  res.json({ store: { ...publicStore, categories, vouchers: storeVouchers } });
});
app.get("/api/catalog/reviews/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647)
    fail(404, "Produk tidak ditemukan.");
  const offset = Math.max(0, Math.min(1000, Number(req.query.offset || 0) || 0));
  const ratingFilter = Number(req.query.rating || 0);
  const validFilter = [1, 2, 3, 4, 5].includes(ratingFilter) ? ratingFilter : 0;
  const pageSize = 10;
  const [summaryRes, listRes] = await Promise.all([
    query(
      `WITH all_reviews AS (
        SELECT r.score AS rating FROM lapakserbada.buyer_reviews r WHERE r.product_id=$1
        UNION ALL SELECT score AS rating FROM lapakserbada.product_reviews WHERE product_id=$1
      ) SELECT count(*)::int AS total, round(avg(rating)::numeric, 1) AS average,
        count(*) FILTER (WHERE rating=5)::int AS r5,
        count(*) FILTER (WHERE rating=4)::int AS r4,
        count(*) FILTER (WHERE rating=3)::int AS r3,
        count(*) FILTER (WHERE rating=2)::int AS r2,
        count(*) FILTER (WHERE rating=1)::int AS r1
      FROM all_reviews`,
      [id],
    ),
    query(
      `WITH all_reviews AS (
        SELECT u.name, r.score AS rating, r.message AS text, false AS sample, r.created_at, a.id AS avatar_id,
          COALESCE((SELECT array_agg(rp.id ORDER BY rp.created_at) FROM lapakserbada.review_photos rp WHERE rp.order_id=r.order_id AND rp.product_id=r.product_id), '{}'::uuid[]) AS photos
        FROM lapakserbada.buyer_reviews r JOIN lapakserbada.orders o ON o.id=r.order_id
        JOIN lapakserbada.users u ON u.id=o.customer LEFT JOIN lapakserbada.profile_photos a ON a.owner=u.id
        WHERE r.product_id=$1
        UNION ALL SELECT reviewer AS name, score AS rating, message AS text, true AS sample, NULL AS created_at, NULL AS avatar_id, '{}'::uuid[] AS photos
        FROM lapakserbada.product_reviews WHERE product_id=$1
      ) SELECT * FROM all_reviews
      WHERE $2::int = 0 OR rating = $2::int
      ORDER BY sample, created_at DESC NULLS LAST
      LIMIT $3 OFFSET $4`,
      [id, validFilter, pageSize + 1, offset],
    ),
  ]);
  const s = summaryRes.rows[0] || { total: 0, average: null, r5: 0, r4: 0, r3: 0, r2: 0, r1: 0 };
  res.json({
    reviews: listRes.rows.slice(0, pageSize),
    hasMore: listRes.rows.length > pageSize,
    summary: {
      total: s.total,
      average: s.average,
      breakdown: { 5: s.r5, 4: s.r4, 3: s.r3, 2: s.r2, 1: s.r1 },
    },
  });
});
async function serveReviewPhoto(req, res) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      req.params.photoId,
    )
  )
    fail(404, "Foto tidak ditemukan.");
  const {
    rows: [photo],
  } = await query(
    "SELECT mime, object_key, content FROM lapakserbada.review_photos WHERE id=$1",
    [req.params.photoId],
  );
  if (!photo) fail(404, "Foto tidak ditemukan.");
  let body = photo.content;
  if (!body && photo.object_key) {
    const stored = await readPhoto(photo.object_key).catch(() => null);
    body = Buffer.isBuffer(stored) ? stored : stored?.body || null;
  }
  if (!body) fail(404, "Foto tidak ditemukan.");
  res
    .type(photo.mime || "image/webp")
    .set("Cache-Control", "public, max-age=31536000, immutable")
    .set("CDN-Cache-Control", "public, max-age=31536000")
    .set("Cloudflare-CDN-Cache-Control", "public, max-age=31536000")
    .set("X-Content-Type-Options", "nosniff")
    .set("Content-Security-Policy", "sandbox; default-src 'none'")
    .send(body);
}
app.get("/api/catalog/review-photos/:photoId", serveReviewPhoto);
app.get("/cdn/img/r/:photoId.webp", serveReviewPhoto);

async function serveStorePhoto(req, res) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      req.params.photoId,
    )
  )
    fail(404, "Foto toko tidak ditemukan.");
  const {
    rows: [photo],
  } = await query(
    "SELECT mime, object_key, content FROM lapakserbada.store_photos WHERE id=$1",
    [req.params.photoId],
  );
  if (!photo) fail(404, "Foto toko tidak ditemukan.");
  let body = photo.content;
  if (!body && photo.object_key) {
    const stored = await readPhoto(photo.object_key).catch(() => null);
    body = Buffer.isBuffer(stored) ? stored : stored?.body || null;
  }
  if (!body) fail(404, "Foto toko tidak ditemukan.");
  res
    .type(photo.mime || "image/webp")
    .set("Cache-Control", "public, max-age=31536000, immutable")
    .set("CDN-Cache-Control", "public, max-age=31536000")
    .set("Cloudflare-CDN-Cache-Control", "public, max-age=31536000")
    .set("X-Content-Type-Options", "nosniff")
    .set("Content-Security-Policy", "sandbox; default-src 'none'")
    .send(body);
}
app.get("/api/catalog/store-photos/:photoId", serveStorePhoto);
app.get("/cdn/img/s/:photoId.webp", serveStorePhoto);

const imageVariants = new Map();
async function serveProductImage(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647)
    fail(404, "Foto tidak ditemukan.");
  const {
    rows: [image],
  } = await query(
    `SELECT i.mime,i.content,i.cos_key FROM lapakserbada.product_images i
    JOIN lapakserbada.products p ON p.id=i.product_id WHERE i.product_id=$1 AND p.active`,
    [id],
  );
  if (!image)
    return res
      .set("Cache-Control", "public, max-age=300")
      .set("X-Content-Type-Options", "nosniff")
      .set("Content-Security-Policy", "sandbox; default-src 'none'")
      .type("image/svg+xml")
      .send(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#f8e9ed"/><path d="M150 175h100l10 83H140zm28 0v-12a22 22 0 0 1 44 0v12" fill="none" stroke="#800020" stroke-width="5" stroke-linejoin="round"/></svg>',
      );
  const requestedWidth = Number(req.params.w ?? req.query.w);
  const width = [160, 200, 320, 400, 800].includes(requestedWidth)
    ? requestedWidth
    : 800;
  const key = image.cos_key && `${image.cos_key}:${width}`;
  let result = key && imageVariants.get(key);
  if (!result) {
    result = (async () => {
      const original = image.cos_key
        ? await readPhoto(image.cos_key).catch(() =>
            fail(503, "Foto belum dapat dimuat."),
          )
        : image.content;
      if (!original) fail(404, "Foto tidak ditemukan.");
      return productImageSize(original, width).then(
        (content) => ({ content, mime: "image/webp" }),
        () => fail(422, "Foto tidak dapat diproses."),
      );
    })();
    if (key) {
      if (imageVariants.size >= 256)
        imageVariants.delete(imageVariants.keys().next().value);
      imageVariants.set(key, result);
      result.catch(() => {
        if (imageVariants.get(key) === result) imageVariants.delete(key);
      });
    }
  }
  const { content, mime } = await result;
  res
    .set("Cache-Control", "public, max-age=31536000, immutable")
    .set("CDN-Cache-Control", "public, max-age=31536000")
    .set("Cloudflare-CDN-Cache-Control", "public, max-age=31536000")
    .set("X-Content-Type-Options", "nosniff")
    .set("Content-Security-Policy", "sandbox; default-src 'none'")
    .type(mime)
    .send(content);
}
app.get("/api/catalog/images/:id", serveProductImage);
app.get("/cdn/img/p/:id-:w.webp", serveProductImage);
app.get("/cdn/img/g/:id/:photoId-:w.webp", (req, res, next) => {
  req.query.w = req.params.w;
  return galleryPhoto(req, res, next);
});
app.use("/api/auth", auth);
app.use("/api/chat", chat);
async function serveProfilePhoto(req, res) {
  const photoId = req.params.id;
  const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!uuidPattern.test(photoId)) fail(404, "Foto tidak ditemukan.");

  const result = await query(
    "SELECT mime,object_key,content FROM lapakserbada.profile_photos WHERE id=$1",
    [photoId],
  );
  const photo = result.rows[0];
  if (!photo) fail(404, "Foto tidak ditemukan.");
  let body = photo.content;
  if (!body && photo.object_key) {
    const stored = await readPhoto(photo.object_key).catch(() => null);
    body = Buffer.isBuffer(stored) ? stored : stored?.body || null;
  }
  if (!body) fail(404, "Foto tidak ditemukan.");

  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.set("CDN-Cache-Control", "public, max-age=31536000");
  res.set("Cloudflare-CDN-Cache-Control", "public, max-age=31536000");
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Security-Policy", "sandbox; default-src 'none'");
  res.type(photo.mime || "image/webp").send(body);
}
app.get("/api/profile-photos/:id", serveProfilePhoto);
app.get("/cdn/img/u/:id.webp", serveProfilePhoto);
app.put(
  "/api/profile-photo",
  async (req, res, next) => {
    res.locals.user = await needUser(req);
    await limit("profile-photo:" + res.locals.user.id, 8, 60);
    next();
  },
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "12mb",
    inflate: false,
  }),
  async (req, res) => {
    const user = res.locals.user;
    const mime = req.headers["content-type"];
    if (!validPhoto(mime, req.body))
      fail(400, "Pilih foto JPG, PNG, atau WebP yang valid.");
    const content = await avatarImage(req.body).catch(() =>
      fail(400, "Foto tidak bisa dibaca atau dimensinya terlalu besar."),
    );
    const avatarId = randomUUID();
    let objectKey = null;
    if (storageConfigured) {
      objectKey = `lapakserbada/avatars/${avatarId}.webp`;
      await putObject(objectKey, "image/webp", content).catch(() => {
        objectKey = null;
      });
    }
    await query(
      `INSERT INTO lapakserbada.profile_photos(owner,id,mime,object_key,content) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(owner) DO UPDATE SET id=excluded.id,mime=excluded.mime,object_key=excluded.object_key,content=excluded.content`,
      [user.id, avatarId, "image/webp", objectKey, objectKey ? null : content],
    );
    res.json({ avatar_id: avatarId });
  },
);
app.use("/api/checkout", checkout);
app.use("/api/vouchers", vouchers);
app.use("/api/support", support);
app.use("/api/whatsapp", whatsapp);
app.use("/api/store/drafts", productDrafts);
app.use("/api/merchandising", merchandising);
app.use("/api/wallet", wallet);
app.use("/api/ppob", ppob);
app.post("/api/h2h-weebhook", handleMeloWebhook);
app.use("/api/categories", categoriesApi);
function notificationHref(eventKey, role) {
  const key = String(eventKey || "");
  if (key.startsWith("seller-settlement:") || key.startsWith("store:"))
    return "/users/store";
  if (key.startsWith("wallet") || key.startsWith("withdrawal:"))
    return "/users/wallet";
  if (key.startsWith("chat:")) return "/chat";
  if (key.startsWith("support-chat:") || key.startsWith("support:"))
    return role === "admin" ? "/users/admin?tab=support" : "/bantuan";
  if (
    key.startsWith("order:") ||
    key.startsWith("payment:") ||
    key.startsWith("awb:") ||
    key.startsWith("shipment:") ||
    key.startsWith("delivered:") ||
    key.startsWith("refund:") ||
    key.startsWith("seller-problem:")
  )
    return "/users/orders";
  return "/users/notifications";
}
app.get("/api/notifications", async (req, res) => {
  const user = await needUser(req);
  const [{ rows }, countRes] = await Promise.all([
    query(
      `SELECT id,event_key,message,created_at,read_at FROM lapakserbada.notifications
      WHERE recipient=$1 ORDER BY id DESC LIMIT 50`,
      [user.id],
    ),
    query(
      "SELECT count(*)::int AS unread FROM lapakserbada.notifications WHERE recipient=$1 AND read_at IS NULL",
      [user.id],
    ),
  ]);
  res.json({
    unreadCount: countRes.rows[0]?.unread || 0,
    notifications: rows.map(({ event_key, ...row }) => ({
      ...row,
      href: notificationHref(event_key, user.role),
    })),
  });
});
app.post("/api/notifications/read", async (req, res) => {
  const user = await needUser(req);
  const id = req.body?.id;
  if (!Number.isInteger(id) || id < 1 || id > 2147483647)
    fail(400, "Notifikasi tidak valid.");
  await query(
    "UPDATE lapakserbada.notifications SET read_at=now() WHERE recipient=$1 AND id=$2 AND read_at IS NULL",
    [user.id, id],
  );
  res.json({ ok: true });
});
app.post("/api/notifications/read-all", async (req, res) => {
  const user = await needUser(req);
  await query(
    "UPDATE lapakserbada.notifications SET read_at=now() WHERE recipient=$1 AND read_at IS NULL",
    [user.id],
  );
  res.json({ ok: true });
});
app.delete("/api/notifications/:id", async (req, res) => {
  const user = await needUser(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647)
    fail(400, "Notifikasi tidak valid.");
  await query(
    "DELETE FROM lapakserbada.notifications WHERE recipient=$1 AND id=$2",
    [user.id, id],
  );
  res.json({ ok: true });
});

const validCartKey =
  /^([1-9]\d{0,9})(?::([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}))?$/i;
function parseCartEntries(raw) {
  if (!Array.isArray(raw) || raw.length > 100) fail(400, "Keranjang tidak valid.");
  const seen = new Map();
  for (const entry of raw) {
    const key = String(entry?.key || "").toLowerCase();
    const match = validCartKey.exec(key);
    const quantity = Number(entry?.quantity);
    if (!match || !Number.isInteger(quantity) || quantity < 1 || quantity > 50)
      continue;
    seen.set(key, {
      key,
      productId: Number(match[1]),
      variantId: match[2] || null,
      quantity: Math.min(50, quantity),
    });
  }
  return [...seen.values()];
}
app.get("/api/cart", async (req, res) => {
  const user = await needUser(req);
  const { rows } = await query(
    `SELECT item_key AS key, product_id AS "productId", variant_id AS "variantId", quantity
    FROM lapakserbada.user_cart_items WHERE customer=$1 ORDER BY updated_at DESC`,
    [user.id],
  );
  res.json({ items: rows });
});
app.post("/api/cart/sync", async (req, res) => {
  const user = await needUser(req);
  const items = parseCartEntries(req.body?.items || []);
  const merge = req.body?.merge === true;
  await transaction(async (client) => {
    if (!merge) {
      await client.query(
        "DELETE FROM lapakserbada.user_cart_items WHERE customer=$1",
        [user.id],
      );
    }
    for (const item of items) {
      await client.query(
        `INSERT INTO lapakserbada.user_cart_items(customer,item_key,product_id,variant_id,quantity,updated_at)
        SELECT $1,$2,p.id,$4,$5,now() FROM lapakserbada.products p
        WHERE p.id=$3 AND p.active
          AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM lapakserbada.product_variants v WHERE v.id=$4 AND v.product_id=p.id AND v.active))
        ON CONFLICT(customer,item_key) DO UPDATE SET
          quantity = CASE WHEN $6::boolean THEN LEAST(50, lapakserbada.user_cart_items.quantity + excluded.quantity) ELSE excluded.quantity END,
          updated_at = now()`,
        [user.id, item.key, item.productId, item.variantId, item.quantity, merge],
      );
    }
  });
  const { rows } = await query(
    `SELECT item_key AS key, product_id AS "productId", variant_id AS "variantId", quantity
    FROM lapakserbada.user_cart_items WHERE customer=$1 ORDER BY updated_at DESC`,
    [user.id],
  );
  res.json({ items: rows });
});
app.get("/api/wishlist", async (req, res) => {
  const user = await needUser(req);
  const { rows } = await query(
    "SELECT product_id FROM lapakserbada.user_wishlist_items WHERE customer=$1 ORDER BY created_at DESC",
    [user.id],
  );
  res.json({ ids: rows.map(({ product_id }) => product_id) });
});
app.post("/api/wishlist/sync", async (req, res) => {
  const user = await needUser(req);
  const raw = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = [
    ...new Set(
      raw
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0 && id <= 2147483647),
    ),
  ].slice(0, 200);
  const merge = req.body?.merge === true;
  await transaction(async (client) => {
    if (!merge) {
      await client.query(
        "DELETE FROM lapakserbada.user_wishlist_items WHERE customer=$1",
        [user.id],
      );
    }
    if (ids.length) {
      await client.query(
        `INSERT INTO lapakserbada.user_wishlist_items(customer,product_id)
        SELECT $1, p.id FROM lapakserbada.products p WHERE p.id=ANY($2::int[]) AND p.active
        ON CONFLICT DO NOTHING`,
        [user.id, ids],
      );
    }
  });
  const { rows } = await query(
    "SELECT product_id FROM lapakserbada.user_wishlist_items WHERE customer=$1 ORDER BY created_at DESC",
    [user.id],
  );
  res.json({ ids: rows.map(({ product_id }) => product_id) });
});

app.get("/api/store", async (req, res) => {
  const user = await needUser(req);
  const {
    rows: [store],
  } = await query(
    `SELECT s.name,s.description,s.status,s.rejection_reason,s.holiday_mode,s.flash_sale_enabled,s.sender,sp.id AS avatar_id
     FROM lapakserbada.stores s LEFT JOIN lapakserbada.store_photos sp ON sp.owner=s.owner WHERE s.owner=$1`,
    [user.id],
  );
  const { rows: products } = await query(
    `SELECT p.id,CASE WHEN p.published THEN p.name ELSE COALESCE(NULLIF(d.data->>'name',''),'Draf produk') END AS name,
    p.price,p.stock,p.category,p.description,p.active,p.weight_grams,p.published,p.sold,p.rating,p.affiliate_enabled,
    d.product_id IS NOT NULL AS has_draft,
    COALESCE(d.data->'photos'->>0, p.gallery_ids[1]::text) AS photo_id,
    (SELECT max(v.price) FROM lapakserbada.product_variants v WHERE v.product_id=p.id AND v.active) AS max_price,
    (SELECT jsonb_agg(jsonb_build_object('id',v.id,'options',v.options,'price',v.price,'stock',v.stock) ORDER BY v.options)
      FROM lapakserbada.product_variants v WHERE v.product_id=p.id AND v.active) AS variants
    FROM lapakserbada.products p LEFT JOIN lapakserbada.product_drafts d ON d.product_id=p.id
    WHERE p.owner=$1 ORDER BY p.id DESC`,
    [user.id],
  );
  res.json({
    store: store ? { ...store, sender: addressWithRegion(store.sender) } : null,
    products,
  });
});
app.put(
  "/api/store/photo",
  async (req, res, next) => {
    const user = await needUser(req);
    await limit("store-photo:" + user.id, 10, 60);
    const { rowCount } = await query(
      "SELECT 1 FROM lapakserbada.stores WHERE owner=$1 AND status='approved'",
      [user.id],
    );
    if (!rowCount) fail(403, "Toko belum aktif.");
    res.locals.user = user;
    next();
  },
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "8mb",
    inflate: false,
  }),
  async (req, res) => {
    if (!validPhoto(req.headers["content-type"], req.body))
      fail(400, "Pilih foto JPG, PNG, atau WebP yang valid.");
    const content = await avatarImage(req.body).catch(() =>
      fail(400, "Foto tidak dapat diproses."),
    );
    const avatarId = randomUUID();
    const objectKey = storageConfigured
      ? `lapakserbada/stores/${avatarId}.webp`
      : null;
    if (objectKey) {
      await putObject(objectKey, "image/webp", content);
    }
    await query(
      `INSERT INTO lapakserbada.store_photos(owner,id,mime,object_key,content)
       VALUES($1,$2,'image/webp',$3,$4)
       ON CONFLICT(owner) DO UPDATE SET id=excluded.id,mime=excluded.mime,object_key=excluded.object_key,content=excluded.content,created_at=now()`,
      [res.locals.user.id, avatarId, objectKey, objectKey ? null : content],
    );
    res.json({ avatar_id: avatarId });
  },
);
app.post("/api/store/settings", async (req, res) => {
  const user = await needUser(req);
  const description = clean(req.body?.description, 300);
  const holidayMode = req.body?.holidayMode === true;
  if (description.length < 5) fail(400, "Isi deskripsi toko minimal 5 karakter.");
  const { rowCount } = await query(
    "UPDATE lapakserbada.stores SET description=$2,holiday_mode=$3 WHERE owner=$1 AND status='approved'",
    [user.id, description, holidayMode],
  );
  if (!rowCount) fail(403, "Toko perlu disetujui admin.");
  res.json({ ok: true });
});
app.post("/api/store/shipping", async (req, res) => {
  const user = await needUser(req);
  const sender = { ...(await shippingAddress(req.body)), email: user.email };
  const result = await query(
    "UPDATE lapakserbada.stores SET sender=$2 WHERE owner=$1 AND status='approved'",
    [user.id, sender],
  );
  if (!result.rowCount) fail(403, "Toko perlu disetujui admin.");
  res.json({ saved: true });
});
app.post("/api/store", async (req, res) => {
  const user = await needUser(req);
  const name = clean(req.body?.name, 60);
  const description = clean(req.body?.description, 300);
  const category = clean(req.body?.category, 40);
  const contactName = clean(req.body?.contact_name || user.name, 60);
  const phone = clean(req.body?.phone, 24);
  const bankName = clean(req.body?.bank_name, 40);
  const bankAccount = clean(req.body?.bank_account, 40);
  if (name.length < 3 || description.length < 5)
    fail(400, "Isi nama dan deskripsi toko.");
  if (phone && !/^(\+?62|0)8\d{7,13}$/.test(phone.replace(/[\s-]/g, "")))
    fail(400, "Format nomor WhatsApp toko tidak valid.");
  let sender = null;
  if (req.body?.regionCode || req.body?.address) {
    const baseSender = await shippingAddress({
      ...req.body,
      recipient: contactName || name,
      phone: phone || "081200000000",
    });
    sender = {
      ...baseSender,
      email: user.email,
      contact_name: contactName,
      category: category || "Umum",
      bank_name: bankName || "",
      bank_account: bankAccount || "",
    };
  } else if (category || phone || bankName || bankAccount) {
    sender = {
      name: contactName || name,
      phone: phone || "",
      email: user.email,
      contact_name: contactName,
      category: category || "Umum",
      bank_name: bankName || "",
      bank_account: bankAccount || "",
    };
  }
  const {
    rows: [existing],
  } = await query(
    "SELECT status FROM lapakserbada.stores WHERE owner=$1",
    [user.id],
  );
  if (existing) {
    if (existing.status !== "rejected")
      fail(409, "Pengajuan atau toko sudah terdaftar.");
    const taken = await query(
      "SELECT 1 FROM lapakserbada.stores WHERE lower(name)=lower($1) AND owner<>$2",
      [name, user.id],
    );
    if (taken.rowCount) fail(409, "Nama toko sudah digunakan.");
    await query(
      "UPDATE lapakserbada.stores SET name=$2,description=$3,sender=COALESCE($4,sender),status='pending',rejection_reason=NULL,created_at=now() WHERE owner=$1",
      [user.id, name, description, sender],
    );
    return res.status(200).json({ status: "pending" });
  }
  const result = await query(
    "INSERT INTO lapakserbada.stores(owner,name,description,sender) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [user.id, name, description, sender],
  );
  if (!result.rowCount) fail(409, "Nama toko sudah terdaftar.");
  res.status(201).json({ status: "pending" });
});
app.get("/api/admin/stores", async (req, res) => {
  await needUser(req, "admin");
  const { rows } = await query(
    `SELECT s.owner,s.name,s.description,s.sender,s.status,s.created_at,u.name AS owner_name,u.email AS owner_email
    FROM lapakserbada.stores s JOIN lapakserbada.users u ON u.id=s.owner
    WHERE s.status='pending' ORDER BY s.created_at ASC, s.name`,
  );
  res.json({ stores: rows });
});
app.post("/api/admin/stores/:owner", async (req, res) => {
  await needUser(req, "admin");
  const status = req.body?.status;
  const reason = clean(req.body?.reason, 200);
  if (
    !["approved", "rejected"].includes(status) ||
    !/^[a-f0-9-]{36}$/i.test(req.params.owner)
  )
    fail(400, "Keputusan tidak valid.");
  if (status === "rejected" && reason.length < 5)
    fail(400, "Tuliskan alasan penolakan minimal 5 karakter.");
  await transaction(async (client) => {
    const result = await client.query(
      "UPDATE lapakserbada.stores SET status=$2,rejection_reason=$3 WHERE owner=$1 AND status='pending'",
      [req.params.owner, status, status === "rejected" ? reason : null],
    );
    if (!result.rowCount) fail(404, "Pengajuan tidak ditemukan.");
    if (status === "approved")
      await client.query(
        "UPDATE lapakserbada.users SET role='seller' WHERE id=$1 AND role='customer'",
        [req.params.owner],
      );
    await notify(
      client,
      req.params.owner,
      "store:" + status,
      status === "approved"
        ? "Pengajuan tokomu disetujui."
        : `Pengajuan tokomu ditolak: ${reason}`,
    );
  });
  res.json({ status });
});
async function saveProduct(req, res) {
  const user = await needUser(req);
  const name = clean(req.body?.name, 100);
  const description = clean(req.body?.description, 500);
  const category = normalizeCategory(req.body?.category);
  const { price, stock, weight, active = true } = req.body || {};
  if (
    !name ||
    !description ||
    !category ||
    !Number.isSafeInteger(price) ||
    price < 1 ||
    price > 100000000 ||
    !Number.isSafeInteger(stock) ||
    stock < 0 ||
    stock > 100000 ||
    !Number.isSafeInteger(weight) ||
    weight < 1 ||
    weight > 20000 ||
    typeof active !== "boolean"
  )
    fail(400, "Periksa kategori, harga, stok, berat, dan deskripsi.");
  const saved = await transaction(async (client) => {
    const resolvedCategory = await resolveOrCreateCategory(
      client,
      category,
      user.id,
    );
    if (req.params.id) {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1 || id > 2147483647)
        fail(404, "Produk tidak ditemukan.");
      const updated = await client.query(
        `UPDATE lapakserbada.products p SET name=$3,category=$4,price=$5,stock=$6,description=$7,weight_grams=$8,active=$9,
        inventory_version=inventory_version+1 WHERE p.id=$1 AND p.owner=$2 AND p.published AND p.gallery_ids IS NULL
        AND cardinality(p.variant_axes)=0 AND EXISTS(SELECT 1 FROM lapakserbada.stores s WHERE s.owner=p.owner AND s.status='approved')`,
        [
          id,
          user.id,
          name,
          resolvedCategory,
          price,
          stock,
          description,
          weight,
          active,
        ],
      );
      if (!updated.rowCount) fail(404, "Produk tidak ditemukan.");
      return { id, status: 200 };
    }
    const {
      rows: [product],
    } = await client.query(
      `INSERT INTO lapakserbada.products(owner,name,shop,category,price,stock,image,description,weight_grams,active)
      SELECT owner,$2,name,$3,$4,$5,'product-default.webp',$6,$7,$8 FROM lapakserbada.stores WHERE owner=$1 AND status='approved' RETURNING id`,
      [
        user.id,
        name,
        resolvedCategory,
        price,
        stock,
        description,
        weight,
        active,
      ],
    );
    if (!product) fail(403, "Toko perlu disetujui admin.");
    return { id: product.id, status: 201 };
  });
  res.status(saved.status).json({ id: saved.id });
}
app.post("/api/store/products", saveProduct);
app.post("/api/store/products/:id", saveProduct);
app.put(
  "/api/store/products/:id/image",
  async (req, res, next) => {
    res.locals.user = await needUser(req);
    await limit("product-image:" + res.locals.user.id, 30, 15);
    next();
  },
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "3mb",
    inflate: false,
  }),
  async (req, res) => {
    const user = res.locals.user;
    const id = Number(req.params.id);
    const mime = req.headers["content-type"];
    if (!Number.isInteger(id) || id < 1 || id > 2147483647)
      fail(404, "Produk tidak ditemukan.");
    if (!validPhoto(mime, req.body))
      fail(400, "Pilih foto JPG, PNG, atau WebP yang valid.");
    const owned = await query(
      `SELECT p.id FROM lapakserbada.products p JOIN lapakserbada.stores s ON s.owner=p.owner
    WHERE p.id=$1 AND p.owner=$2 AND p.gallery_ids IS NULL AND p.published AND s.status='approved'`,
      [id, user.id],
    );
    if (!owned.rowCount) fail(404, "Produk tidak ditemukan.");
    const processed = await productImageSize(req.body, 1200).catch(() =>
      fail(400, "Foto tidak bisa dibaca atau dimensinya terlalu besar."),
    );
    const key = await savePhoto(id, "image/webp", processed).catch(() =>
      fail(502, "Foto belum dapat disimpan."),
    );
    await query(
      `INSERT INTO lapakserbada.product_images(product_id,mime,cos_key) VALUES($1,$2,$3)
    ON CONFLICT(product_id) DO UPDATE SET mime=excluded.mime,cos_key=excluded.cos_key,content=NULL`,
      [id, "image/webp", key],
    );
    res.json({ ok: true });
  },
);

app.use("/api", (_req, res) =>
  res.status(404).json({ error: "Halaman API tidak ditemukan." }),
);
app.use((error, _req, res, _next) => {
  const status = Number.isInteger(error.status) ? error.status : 500;
  if (status >= 500) console.error("API:", error.code || error.name);
  res.status(status).json({
    error: status === 500 ? "Server sedang bermasalah." : error.message,
  });
});
// Hindari pekerja ganda saat memeriksa server baru.
if (process.env.BACKGROUND_WORKERS !== "false") {
  startReconciliation();
  startShipmentTracking();
  startOrderCompletion();
  startWalletChecks();
  startPpobChecks();
  startActivityCleanup();
}
app.listen(Number(process.env.PORT || 3000), "127.0.0.1");
if (process.env.BACKGROUND_WORKERS !== "false") startWhatsAppNotifications();
