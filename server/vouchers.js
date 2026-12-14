import { Router } from "express";
import { randomUUID } from "node:crypto";
import { query } from "./db.js";
import { clean, fail, needUser } from "./security.js";

export const vouchers = Router();
export const voucherCode = (code) => clean(code, 25).toUpperCase();
const validCode = /^[A-Z0-9_-]{3,25}$/;

function roundedShare(amount, part, total) {
  if (!total) return 0;
  const base = BigInt(total);
  return Number((2n * BigInt(amount) * BigInt(part) + base) / (2n * base));
}

async function issuer(req) {
  const user = await needUser(req);
  if (user.role === "admin") return null;
  const store = await query(
    "SELECT owner FROM lapakserbada.stores WHERE owner=$1 AND status='approved'",
    [user.id],
  );
  if (!store.rowCount) fail(403, "Akses voucher belum tersedia.");
  return user.id;
}
vouchers.get("/", async (req, res) => {
  const owner = await issuer(req);
  const { rows } = await query(
    `SELECT v.code,v.kind,v.value,v.minimum,v.max_discount,v.quota,v.per_customer,
      v.starts_at,v.ends_at,v.active,v.category,v.product_id,p.name AS product_name,
      (SELECT count(*)::int FROM lapakserbada.payments pay WHERE pay.voucher_id=v.id AND pay.status IN ('pending','paid')) AS used_count
    FROM lapakserbada.vouchers v
    LEFT JOIN lapakserbada.products p ON p.id=v.product_id
    WHERE v.owner IS NOT DISTINCT FROM $1 ORDER BY v.starts_at DESC LIMIT 50`,
    [owner],
  );
  res.json({ vouchers: rows });
});
vouchers.post("/", async (req, res) => {
  const owner = await issuer(req);
  const {
    kind,
    value,
    minimum,
    maxDiscount,
    quota,
    perCustomer,
    startsAt,
    endsAt,
  } = req.body || {};
  const code = voucherCode(req.body?.code);
  const category = clean(req.body?.category, 35) || null;
  const productId = req.body?.productId ?? null;
  const now = Date.now(),
    start = Date.parse(startsAt),
    end = Date.parse(endsAt);
  if (
    !validCode.test(code) ||
    !["fixed", "percent"].includes(kind) ||
    ![value, minimum, maxDiscount, quota, perCustomer].every(
      Number.isSafeInteger,
    ) ||
    value < 1 ||
    value > 100000000 ||
    (kind === "percent" && value > 100) ||
    minimum < 0 ||
    minimum > 100000000 ||
    maxDiscount < 0 ||
    maxDiscount > 100000000 ||
    quota < 1 ||
    quota > 100000 ||
    perCustomer < 1 ||
    perCustomer > quota ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start ||
    end <= now ||
    (productId !== null &&
      (!Number.isInteger(productId) || productId < 1 || productId > 2147483647))
  )
    fail(400, "Periksa kode, nilai, kuota, produk, dan periode voucher.");
  if (
    productId !== null &&
    !(
      await query(
        `SELECT 1 FROM lapakserbada.products WHERE id=$1 AND ($2::uuid IS NULL OR owner=$2)
    AND ($3::text IS NULL OR category=$3)`,
        [productId, owner, category],
      )
    ).rowCount
  )
    fail(400, "Produk di luar cakupan toko atau kategori.");
  const result = await query(
    `INSERT INTO lapakserbada.vouchers(id,owner,code,kind,value,minimum,max_discount,quota,per_customer,starts_at,ends_at,category,product_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(code) DO NOTHING`,
    [
      randomUUID(),
      owner,
      code,
      kind,
      value,
      minimum,
      maxDiscount || null,
      quota,
      perCustomer,
      new Date(start),
      new Date(end),
      category,
      productId,
    ],
  );
  if (!result.rowCount) fail(409, "Kode voucher sudah digunakan.");
  res.status(201).json({ code });
});
vouchers.post("/:code/disable", async (req, res) => {
  const owner = await issuer(req);
  const result = await query(
    "UPDATE lapakserbada.vouchers SET active=false WHERE code=$1 AND owner IS NOT DISTINCT FROM $2",
    [voucherCode(req.params.code), owner],
  );
  if (!result.rowCount) fail(404, "Voucher tidak ditemukan.");
  res.json({ ok: true });
});

export async function calculateVoucher(
  client,
  code,
  customer,
  groups,
  lock = false,
) {
  if (!code)
    return {
      id: null,
      owner: null,
      discounts: new Map(),
      itemDiscounts: new Map(),
      total: 0,
    };
  if (!validCode.test(code)) fail(400, "Kode voucher salah.");
  const {
    rows: [voucher],
  } = await client.query(
    `SELECT * FROM lapakserbada.vouchers
    WHERE code=$1 AND active AND starts_at<=now() AND ends_at>now() ` +
      (lock ? "FOR UPDATE" : ""),
    [code],
  );
  if (!voucher) fail(409, "Voucher tidak tersedia.");
  const {
    rows: [uses],
  } = await client.query(
    `SELECT count(*)::int AS total,count(*) FILTER(WHERE customer=$2)::int AS personal
    FROM lapakserbada.payments WHERE voucher_id=$1 AND status IN ('pending','paid')`,
    [voucher.id, customer],
  );
  if (uses.total >= voucher.quota || uses.personal >= voucher.per_customer)
    fail(409, "Kuota voucher habis.");
  const { rows: categories } = voucher.category
    ? await client.query(
        `SELECT id,category FROM lapakserbada.products
    WHERE id=ANY($1::integer[])`,
        [groups.flatMap(({ items }) => items.map(({ id }) => id))],
      )
    : { rows: [] };
  const allowed = new Set(
    categories
      .filter((row) => row.category === voucher.category)
      .map(({ id }) => id),
  );
  const rupiah = (n) =>
    new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      maximumFractionDigits: 0,
    }).format(n);
  const storeGroups = groups.filter(
    (group) => !voucher.owner || group.seller === voucher.owner,
  );
  const eligible = storeGroups
    .map((group) => {
      const items = group.items.filter(
        (item) =>
          !item.flashId &&
          (!voucher.product_id || item.id === voucher.product_id) &&
          (!voucher.category || allowed.has(item.id)),
      );
      return {
        id: group.id,
        items,
        subtotal: items.reduce(
          (sum, item) => sum + item.price * item.quantity,
          0,
        ),
      };
    })
    .filter((group) => group.subtotal > 0);
  const subtotal = eligible.reduce((sum, group) => sum + group.subtotal, 0);
  if (!subtotal) {
    if (!storeGroups.length)
      fail(409, "Voucher ini hanya berlaku untuk toko tertentu.");
    const hasOnlyFlash = storeGroups.every((g) =>
      g.items.every((item) => item.flashId),
    );
    if (hasOnlyFlash)
      fail(409, "Voucher tidak berlaku untuk produk Flash Sale.");
    if (voucher.product_id)
      fail(409, "Voucher ini hanya berlaku untuk produk tertentu.");
    if (voucher.category)
      fail(409, `Voucher ini hanya berlaku untuk kategori ${voucher.category}.`);
    fail(409, "Belanja belum memenuhi syarat voucher.");
  }
  if (subtotal < voucher.minimum) {
    const diff = voucher.minimum - subtotal;
    fail(
      409,
      `Minimal belanja ${rupiah(voucher.minimum)} (tambah ${rupiah(diff)} lagi).`,
    );
  }
  const value =
    voucher.kind === "fixed"
      ? voucher.value
      : Math.floor((subtotal * voucher.value) / 100);
  const total = Math.min(
    value,
    voucher.max_discount ?? value,
    subtotal - eligible.length,
  );
  if (total < 1) fail(409, "Voucher tidak dapat diterapkan.");
  const discounts = new Map();
  const itemDiscounts = new Map();
  let remaining = total;
  let remainingCapacity = subtotal - eligible.length;
  for (const group of eligible) {
    const capacity = group.subtotal - 1;
    const amount = roundedShare(remaining, capacity, remainingCapacity);
    discounts.set(group.id, amount);
    let rest = amount;
    let base = group.subtotal;
    for (const item of group.items) {
      const value = item.price * item.quantity;
      const discount = roundedShare(rest, value, base);
      itemDiscounts.set(item, discount);
      rest -= discount;
      base -= value;
    }
    remaining -= amount;
    remainingCapacity -= capacity;
  }
  return {
    id: voucher.id,
    owner: voucher.owner,
    discounts,
    itemDiscounts,
    total,
  };
}

export async function availableVouchers(client, customer, groups) {
  const sellers = [...new Set(groups.map(({ seller }) => seller))];
  const productIds = [
    ...new Set(groups.flatMap(({ items }) => items.map(({ id }) => id))),
  ];
  const [{ rows: candidates }, { rows: productCats }] = await Promise.all([
    client.query(
      `SELECT v.*, s.name AS shop_name,
        (SELECT count(*)::int FROM lapakserbada.payments p WHERE p.voucher_id=v.id AND p.status IN ('pending','paid')) AS used_total,
        (SELECT count(*)::int FROM lapakserbada.payments p WHERE p.voucher_id=v.id AND p.customer=$1 AND p.status IN ('pending','paid')) AS used_personal
      FROM lapakserbada.vouchers v
      LEFT JOIN lapakserbada.stores s ON s.owner=v.owner
      WHERE v.active AND v.starts_at<=now() AND v.ends_at>now()
        AND (v.owner IS NULL OR v.owner=ANY($2::uuid[]))
      ORDER BY (v.owner IS NULL) DESC, v.value DESC LIMIT 25`,
      [customer, sellers],
    ),
    productIds.length
      ? client.query(
          "SELECT id,category FROM lapakserbada.products WHERE id=ANY($1::int[])",
          [productIds],
        )
      : { rows: [] },
  ]);
  const catById = new Map(productCats.map(({ id, category }) => [id, category]));
  const result = [];
  for (const v of candidates) {
    if (v.used_total >= v.quota || v.used_personal >= v.per_customer) continue;
    const storeGroups = groups.filter((g) => !v.owner || g.seller === v.owner);
    const eligibleGroups = storeGroups
      .map((g) => {
        const items = g.items.filter(
          (item) =>
            !item.flashId &&
            (!v.product_id || item.id === v.product_id) &&
            (!v.category || catById.get(item.id) === v.category),
        );
        return {
          subtotal: items.reduce((s, i) => s + i.price * i.quantity, 0),
        };
      })
      .filter((g) => g.subtotal > 0);
    const subtotal = eligibleGroups.reduce((s, g) => s + g.subtotal, 0);
    let eligible = false;
    let discount = 0;
    let shortfall = 0;
    let reason = "";
    if (!subtotal) {
      if (storeGroups.every((g) => g.items.every((i) => i.flashId)))
        reason = "Tidak berlaku untuk Flash Sale";
      else if (v.category) reason = `Khusus kategori ${v.category}`;
      else if (v.product_id) reason = "Khusus produk tertentu";
      else reason = "Produk belum memenuhi syarat";
    } else if (subtotal < v.minimum) {
      shortfall = v.minimum - subtotal;
      reason = "Belum mencapai minimal belanja";
    } else {
      const raw =
        v.kind === "fixed"
          ? v.value
          : Math.floor((subtotal * v.value) / 100);
      discount = Math.min(
        raw,
        v.max_discount ?? raw,
        subtotal - eligibleGroups.length,
      );
      eligible = discount >= 1;
      if (!eligible) reason = "Diskon tidak dapat diterapkan";
    }
    result.push({
      code: v.code,
      kind: v.kind,
      value: v.value,
      minimum: v.minimum,
      maxDiscount: v.max_discount,
      category: v.category,
      storeName: v.shop_name || null,
      endsAt: v.ends_at,
      eligible,
      discount,
      shortfall,
      reason,
    });
  }
  return result.sort(
    (a, b) => Number(b.eligible) - Number(a.eligible) || b.discount - a.discount,
  );
}
