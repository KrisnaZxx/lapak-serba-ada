import { randomUUID } from "node:crypto";
import { raw, Router } from "express";
import { query, transaction } from "./db.js";
import { productImageSize, validPhoto } from "./images.js";
import { clean, fail, limit, needUser } from "./security.js";
import { readPhoto, savePhoto } from "./storage.js";
import { normalizeCategory, resolveOrCreateCategory } from "./categories.js";

export const productDrafts = Router();
export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const emptyDraft = {
  name: "",
  description: "",
  category: "",
  tags: [],
  price: null,
  stock: null,
  weight: null,
  axes: [],
  variants: [],
  photos: [],
  affiliateEnabled: false,
  active: true,
  baseVersion: 0,
};
const within = (value, min, max) =>
  Number.isSafeInteger(value) && value >= min && value <= max;

export function productId(value) {
  const id = Number(value);
  if (!within(id, 1, 2147483647)) fail(404, "Produk tidak ditemukan.");
  return id;
}

function quantity(value, min, max) {
  if (value === "" || value == null) return null;
  if (!within(value, min, max))
    fail(400, "Periksa harga, stok, dan berat produk.");
  return value;
}

function draftFields(body) {
  if (
    !Array.isArray(body.axes) ||
    body.axes.length > 2 ||
    !Array.isArray(body.variants) ||
    body.variants.length > 64 ||
    !Array.isArray(body.photos) ||
    body.photos.length > 8 ||
    !within(body.baseVersion, 0, 2147483647)
  )
    fail(400, "Periksa variasi, foto, dan data produk.");
  const axes = body.axes.map((axis) => clean(axis, 24));
  const photos = body.photos.map((id) => String(id).toLowerCase());
  if (
    new Set(photos).size !== photos.length ||
    photos.some((id) => id !== "legacy" && !uuid.test(id))
  )
    fail(400, "Susunan foto tidak valid.");
  const variants = body.variants.map((row) => {
    if (
      !uuid.test(row?.id) ||
      !Array.isArray(row.options) ||
      row.options.length !== axes.length ||
      !axes.length ||
      (row.photoId && !photos.includes(row.photoId))
    )
      fail(400, "Pilihan variasi tidak valid.");
    return {
      id: row.id.toLowerCase(),
      options: row.options.map((value) => clean(value, 35)),
      price: quantity(row.price, 1, 100000000),
      stock: quantity(row.stock, 0, 100000),
      weight: quantity(row.weight, 1, 20000),
      photoId: row.photoId || null,
      active: row.active !== false,
    };
  });
  if (new Set(variants.map(({ id }) => id)).size !== variants.length)
    fail(400, "ID variasi berulang.");
  const rawTags = Array.isArray(body.tags)
    ? body.tags
    : typeof body.tags === "string"
      ? body.tags.split(",")
      : [];
  const seenTags = new Set();
  const tags = [];
  for (const item of rawTags) {
    const cleaned = clean(item, 24).replace(/^#+/, "").trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seenTags.has(key)) continue;
    seenTags.add(key);
    tags.push(cleaned);
    if (tags.length >= 3) break;
  }
  return {
    name: clean(body.name, 100),
    description: clean(body.description, 500),
    category: clean(body.category, 35),
    tags,
    price: quantity(body.price, 1, 100000000),
    stock: quantity(body.stock, 0, 100000),
    weight: quantity(body.weight, 1, 20000),
    active: body.active !== false,
    affiliateEnabled: body.affiliateEnabled === true,
    axes,
    variants,
    photos,
    baseVersion: body.baseVersion,
  };
}

const variantFields = `id,product_id AS "productId",options,price,stock,weight_grams AS weight,photo_id AS "photoId"`;

export async function withProductDetails(products) {
  if (!products.length) return products;
  const ids = products.map(({ id }) => id);
  const { rows } = await query(
    `SELECT ${variantFields} FROM lapakserbada.product_variants
    WHERE product_id=ANY($1::int[]) AND active ORDER BY options`,
    [ids],
  );
  const variantsByProduct = Map.groupBy(rows, ({ productId }) => productId);
  return products.map((product) => ({
    ...product,
    variants: variantsByProduct.get(product.id) || [],
  }));
}

async function ownedProduct(client, id, owner, lock = false) {
  const {
    rows: [product],
  } = await client.query(
    `SELECT p.*, EXISTS(SELECT 1 FROM lapakserbada.product_images i WHERE i.product_id=p.id) AS legacy_photo
    FROM lapakserbada.products p JOIN lapakserbada.stores s ON s.owner=p.owner
    WHERE p.id=$1 AND p.owner=$2 AND s.status='approved' ${lock ? "FOR UPDATE OF p" : ""}`,
    [id, owner],
  );
  if (!product) fail(404, "Produk tidak ditemukan.");
  return product;
}

productDrafts.get("/:id", async (req, res) => {
  const user = await needUser(req);
  const id = productId(req.params.id);
  const product = await ownedProduct({ query }, id, user.id);
  const [
    {
      rows: [draft],
    },
    { rows: variants },
  ] = await Promise.all([
    query(
      "SELECT data,revision FROM lapakserbada.product_drafts WHERE product_id=$1",
      [id],
    ),
    query(
      `SELECT ${variantFields} FROM lapakserbada.product_variants WHERE product_id=$1 AND active ORDER BY options`,
      [id],
    ),
  ]);
  const live = {
    name: product.name,
    description: product.description,
    category: product.category,
    tags: Array.isArray(product.tags) ? product.tags : [],
    price: product.price,
    stock: product.stock,
    weight: product.weight_grams,
    axes: product.variant_axes,
    variants,
    photos: product.gallery_ids ?? (product.legacy_photo ? ["legacy"] : []),
    active: product.active,
    affiliateEnabled: product.affiliate_enabled,
    baseVersion: product.inventory_version,
  };
  res.json({
    id,
    revision: draft?.revision || 0,
    data: draft?.data || live,
    live,
    published: product.published,
  });
});

productDrafts.post("/", async (req, res) => {
  const user = await needUser(req);
  const key = req.body?.key;
  if (!uuid.test(key)) fail(400, "Draf tidak valid.");
  await limit("product-draft:" + user.id, 30, 15);
  const draft = await transaction(async (client) => {
    const {
      rows: [store],
    } = await client.query(
      "SELECT name FROM lapakserbada.stores WHERE owner=$1 AND status='approved' FOR UPDATE",
      [user.id],
    );
    if (!store) fail(403, "Toko perlu disetujui admin.");
    const {
      rows: [existing],
    } = await client.query(
      `SELECT p.id,d.revision FROM lapakserbada.product_drafts d
      JOIN lapakserbada.products p ON p.id=d.product_id WHERE d.creation_key=$1 AND p.owner=$2`,
      [key, user.id],
    );
    if (existing) return existing;
    const {
      rows: [product],
    } = await client.query(
      `INSERT INTO lapakserbada.products(owner,name,shop,category,price,stock,image,description,active,published)
      VALUES($1,'Draf produk',$2,'',1,0,'','',false,false) RETURNING id`,
      [user.id, store.name],
    );
    await client.query(
      "INSERT INTO lapakserbada.product_drafts(product_id,creation_key,data) VALUES($1,$2,$3)",
      [product.id, key, emptyDraft],
    );
    return { id: product.id, revision: 1 };
  });
  res.status(201).json(draft);
});

async function checkDraft(client, id, revision) {
  const {
    rows: [draft],
  } = await client.query(
    "SELECT data,revision FROM lapakserbada.product_drafts WHERE product_id=$1",
    [id],
  );
  if (revision !== (draft?.revision || 0))
    fail(409, "Draf berubah. Buka ulang editor untuk melihat versi terbaru.");
  return draft;
}

async function checkPhotos(client, product, photos) {
  const ids = photos.filter((id) => id !== "legacy");
  const { rowCount } = await client.query(
    "SELECT id FROM lapakserbada.product_gallery WHERE product_id=$1 AND id=ANY($2::uuid[])",
    [product.id, ids],
  );
  if (
    rowCount !== ids.length ||
    (photos.includes("legacy") &&
      (!product.legacy_photo || product.gallery_ids))
  )
    fail(400, "Salah satu foto tidak tersedia. Pilih ulang foto produk.");
}

productDrafts.post("/:id", async (req, res) => {
  const user = await needUser(req);
  const id = productId(req.params.id);
  const data = draftFields(req.body?.data || {});
  const revision = await transaction(async (client) => {
    const product = await ownedProduct(client, id, user.id, true);
    await checkDraft(client, id, req.body?.revision);
    await checkPhotos(client, product, data.photos);
    const {
      rows: [draft],
    } = await client.query(
      `INSERT INTO lapakserbada.product_drafts AS d(product_id,data) VALUES($1,$2)
      ON CONFLICT(product_id) DO UPDATE SET data=excluded.data,revision=d.revision+1,updated_at=now()
      RETURNING revision`,
      [id, data],
    );
    return draft.revision;
  });
  res.json({ id, revision });
});

productDrafts.put(
  "/:id/photos",
  async (req, res, next) => {
    const user = await needUser(req);
    await limit("product-photos:" + user.id, 60, 15);
    res.locals.product = await ownedProduct(
      { query },
      productId(req.params.id),
      user.id,
    );
    next();
  },
  raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "3mb",
    inflate: false,
  }),
  async (req, res) => {
    if (!validPhoto(req.headers["content-type"], req.body))
      fail(400, "Pilih foto JPG, PNG, atau WebP yang valid.");
    const product = res.locals.product;
    const image = await productImageSize(req.body, 1200).catch(() =>
      fail(400, "Foto tidak bisa dibaca."),
    );
    const key = await savePhoto(product.id, "image/webp", image).catch(() =>
      fail(502, "Foto belum dapat disimpan."),
    );
    const {
      rows: [photo],
    } = await query(
      `INSERT INTO lapakserbada.product_gallery(id,product_id,mime,object_key)
    VALUES($1,$2,'image/webp',$3) ON CONFLICT(product_id,object_key) DO UPDATE SET mime=excluded.mime RETURNING id`,
      [randomUUID(), product.id, key],
    );
    res.status(201).json(photo);
  },
);

function checkPublication(data) {
  const variants = data.variants.filter(({ active }) => active);
  const optionName = (value) => value.toLocaleLowerCase("id");
  if (
    !data.name ||
    !data.description ||
    !normalizeCategory(data.category) ||
    !data.photos.length
  )
    fail(
      400,
      "Lengkapi nama, kategori (3–35 karakter), deskripsi, dan minimal satu foto produk.",
    );
  if (data.axes.length) {
    const combinations = variants.map(({ options }) =>
      JSON.stringify(options.map(optionName)),
    );
    if (
      !variants.length ||
      data.axes.some((value) => !value) ||
      new Set(data.axes.map(optionName)).size !== data.axes.length ||
      new Set(combinations).size !== variants.length ||
      variants.some(
        (row) =>
          row.options.some((value) => !value) ||
          row.price === null ||
          row.stock === null ||
          row.weight === null,
      )
    )
      fail(
        400,
        "Lengkapi pilihan, harga, stok, dan berat setiap variasi yang dijual.",
      );
  } else if (
    data.price === null ||
    data.stock === null ||
    data.weight === null
  ) {
    fail(400, "Lengkapi harga, stok, dan berat produk.");
  }
  return variants;
}

async function publishPhotos(client, product, photos) {
  let legacyId;
  if (photos.includes("legacy")) {
    const {
      rows: [legacy],
    } = await client.query(
      `INSERT INTO lapakserbada.product_gallery(id,product_id,mime,object_key,content)
      SELECT $2,product_id,mime,cos_key,content FROM lapakserbada.product_images WHERE product_id=$1
      ON CONFLICT(product_id,object_key) DO UPDATE SET mime=excluded.mime RETURNING id`,
      [product.id, randomUUID()],
    );
    legacyId = legacy.id;
  }
  return {
    ids: photos.map((id) => (id === "legacy" ? legacyId : id)),
    legacyId,
  };
}

productDrafts.delete("/:id", async (req, res) => {
  const user = await needUser(req);
  const id = productId(req.params.id);
  const deleted = await transaction(async (client) => {
    const product = await ownedProduct(client, id, user.id);
    if (!product.published) {
      await client.query("DELETE FROM lapakserbada.products WHERE id=$1", [
        id,
      ]);
      return "deleted";
    }
    await client.query(
      "DELETE FROM lapakserbada.product_drafts WHERE product_id=$1",
      [id],
    );
    return "discarded";
  });
  res.json({ mode: deleted });
});

productDrafts.post("/:id/toggle-active", async (req, res) => {
  const user = await needUser(req);
  const id = productId(req.params.id);
  const active = Boolean(req.body?.active);
  const { rowCount } = await query(
    `UPDATE lapakserbada.products SET active=$3 WHERE id=$1 AND owner=$2 AND published`,
    [id, user.id, active],
  );
  if (!rowCount) fail(404, "Produk tidak ditemukan.");
  res.json({ active });
});

productDrafts.post("/:id/publish", async (req, res) => {
  const user = await needUser(req);
  const id = productId(req.params.id);
  await transaction(async (client) => {
    const product = await ownedProduct(client, id, user.id, true);
    const draft = await checkDraft(client, id, req.body?.revision);
    if (!draft) fail(409, "Simpan perubahan sebelum menerbitkan.");
    const data = draft.data;
    const variants = checkPublication(data);
    if (data.baseVersion !== product.inventory_version) {
      let stockChanged = false;
      if (Boolean(product.variant_axes.length) !== Boolean(data.axes.length)) {
        stockChanged = true;
      } else if (data.axes.length) {
        const { rows: liveVars } = await client.query(
          "SELECT id, stock FROM lapakserbada.product_variants WHERE product_id=$1 AND active",
          [id],
        );
        const liveMap = new Map(liveVars.map((v) => [v.id, v.stock]));
        stockChanged =
          liveVars.length !== variants.length ||
          variants.some((v) => liveMap.get(v.id) !== v.stock);
      } else if (data.stock !== product.stock) {
        stockChanged = true;
      }
      if (stockChanged) {
        fail(
          409,
          "Stok berubah sejak editor dibuka. Ambil stok terbaru lalu periksa dan terbitkan ulang.",
        );
      }
    }
    if (Boolean(product.variant_axes.length) !== Boolean(data.axes.length)) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM lapakserbada.orders WHERE status='pending' AND items @> $1::jsonb LIMIT 1`,
        [JSON.stringify([{ id }])],
      );
      if (rowCount)
        fail(
          409,
          "Tunggu pembayaran yang masih berjalan sebelum mengganti jenis stok produk.",
        );
    }
    await checkPhotos(client, product, data.photos);
    const gallery = await publishPhotos(client, product, data.photos);
    await client.query(
      "UPDATE lapakserbada.product_variants SET active=false WHERE product_id=$1 AND active",
      [id],
    );
    for (const row of variants) {
      const result = await client.query(
        `INSERT INTO lapakserbada.product_variants AS v(id,product_id,options,price,stock,weight_grams,photo_id)
        VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(id) DO UPDATE SET options=excluded.options,price=excluded.price,stock=excluded.stock,
        weight_grams=excluded.weight_grams,photo_id=excluded.photo_id,active=true
        WHERE v.product_id=excluded.product_id AND v.options=excluded.options`,
        [
          row.id,
          id,
          row.options,
          row.price,
          row.stock,
          row.weight,
          row.photoId === "legacy" ? gallery.legacyId : row.photoId,
        ],
      );
      if (!result.rowCount)
        fail(
          409,
          "Salah satu kombinasi variasi berubah. Buat ulang kombinasi tersebut.",
        );
    }
    const inStock = variants.filter((row) => row.stock > 0);
    const price = variants.length
      ? Math.min(
          ...(inStock.length ? inStock : variants).map((row) => row.price),
        )
      : data.price;
    const stock = variants.length
      ? variants.reduce((sum, row) => sum + row.stock, 0)
      : data.stock;
    const weight = variants.length
      ? Math.max(...variants.map((row) => row.weight))
      : data.weight;
    const resolvedCategory = await resolveOrCreateCategory(
      client,
      data.category,
      user.id,
    );
    const cleanTags = Array.isArray(data.tags)
      ? data.tags.map((t) => clean(t, 24)).filter(Boolean).slice(0, 3)
      : [];
    await client.query(
      `UPDATE lapakserbada.products SET name=$2,description=$3,category=$4,price=$5,stock=$6,weight_grams=$7,
      variant_axes=$8,gallery_ids=$9,affiliate_enabled=$10,active=$11,tags=$12,published=true,inventory_version=inventory_version+1,
      old_price=CASE WHEN old_price>$5 THEN old_price ELSE NULL END WHERE id=$1`,
      [
        id,
        data.name,
        data.description,
        resolvedCategory,
        price,
        stock,
        weight,
        data.axes,
        gallery.ids,
        data.affiliateEnabled,
        data.active,
        cleanTags,
      ],
    );
    // Pertahankan foto utama untuk katalog dan tautan lama.
    await client.query(
      `INSERT INTO lapakserbada.product_images(product_id,mime,cos_key,content)
      SELECT product_id,mime,object_key,content FROM lapakserbada.product_gallery WHERE id=$1
      ON CONFLICT(product_id) DO UPDATE SET mime=excluded.mime,cos_key=excluded.cos_key,content=excluded.content`,
      [gallery.ids[0]],
    );
    await client.query(
      "DELETE FROM lapakserbada.product_drafts WHERE product_id=$1",
      [id],
    );
  });
  res.json({ id });
});

const galleryVariants = new Map();

function photoHandler(privatePhoto) {
  return async (req, res) => {
    const id = productId(req.params.productId || req.params.id);
    const photoId = req.params.photoId;
    if (!uuid.test(photoId) && !(privatePhoto && photoId === "legacy"))
      fail(404, "Foto tidak ditemukan.");
    if (privatePhoto)
      await ownedProduct({ query }, id, (await needUser(req)).id);
    const {
      rows: [photo],
    } =
      photoId === "legacy"
        ? await query(
            "SELECT mime,cos_key AS object_key,content FROM lapakserbada.product_images WHERE product_id=$1",
            [id],
          )
        : await query(
            `SELECT g.mime,g.object_key,g.content FROM lapakserbada.product_gallery g
        JOIN lapakserbada.products p ON p.id=g.product_id WHERE g.product_id=$1 AND g.id=$2
        AND ($3::boolean OR (p.active AND g.id=ANY(p.gallery_ids)))`,
            [id, photoId, privatePhoto],
          );
    if (!photo) fail(404, "Foto tidak ditemukan.");
    const requestedWidth = Number(req.query.w);
    const width = [160, 200, 320, 400, 800].includes(requestedWidth)
      ? requestedWidth
      : 0;
    const cacheKey =
      !privatePhoto && `${photo.object_key || photoId}:${width || "orig"}`;
    let pending = cacheKey && galleryVariants.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const rawContent =
          photo.content ||
          (await readPhoto(photo.object_key).catch(() =>
            fail(503, "Foto belum dapat dimuat."),
          ));
        if (!rawContent) fail(404, "Foto tidak ditemukan.");
        if (width) {
          const resized = await productImageSize(rawContent, width).catch(() =>
            fail(422, "Foto tidak dapat diproses."),
          );
          return { content: resized, mime: "image/webp" };
        }
        return { content: rawContent, mime: photo.mime };
      })();
      if (cacheKey) {
        if (galleryVariants.size >= 256)
          galleryVariants.delete(galleryVariants.keys().next().value);
        galleryVariants.set(cacheKey, pending);
        pending.catch(() => {
          if (galleryVariants.get(cacheKey) === pending)
            galleryVariants.delete(cacheKey);
        });
      }
    }
    const { content, mime } = await pending;
    res
      .set(
        "Cache-Control",
        privatePhoto
          ? "private, max-age=60"
          : "public, max-age=31536000, immutable",
      )
      .set(
        "CDN-Cache-Control",
        privatePhoto ? "private, no-store" : "public, max-age=31536000",
      )
      .set(
        "Cloudflare-CDN-Cache-Control",
        privatePhoto ? "private, no-store" : "public, max-age=31536000",
      )
      .set("X-Content-Type-Options", "nosniff")
      .set("Content-Security-Policy", "sandbox; default-src 'none'")
      .type(mime)
      .send(content);
  };
}

productDrafts.get("/:productId/photos/:photoId", photoHandler(true));
export const galleryPhoto = photoHandler(false);
