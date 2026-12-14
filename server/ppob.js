import { createHmac } from "node:crypto";
import { Router } from "express";
import { notify, query, transaction } from "./db.js";
import { uuid } from "./products.js";
import { clean, equal, fail, limit, needUser } from "./security.js";
import { postTransfers, transfer, userWallet } from "./wallet.js";
import {
  midtransReady,
  paymentMethods,
  paymentStatus,
  snapPayment,
} from "./midtrans.js";

export const ppob = Router();
const categories = [
  "PULSA",
  "DATA",
  "PLN_PRA",
  "EWALLET",
  "GAME",
  "GIFT_CARD",
  "SOCIAL",
  "APP",
];
const categorySlug = {
  PULSA: "pulsa",
  DATA: "paket-data",
  PLN_PRA: "token-pln",
  EWALLET: "ewallet",
  GAME: "game",
  GIFT_CARD: "gift-card",
  SOCIAL: "social",
  APP: "aplikasi",
};
const meloCategorySlugByApp = {
  PULSA: "pulsa",
  DATA: "pulsa",
  PLN_PRA: "pln",
  EWALLET: "ewallet",
  GAME: "game",
  GIFT_CARD: "gift-card",
  SOCIAL: "social",
  APP: "aplikasi-langganan",
};
const popularBrandPatterns = {
  PULSA: [/^telkomsel/i, /^indosat/i, /^xl$/i, /^axis/i, /^3$/i, /^smartfren/i, /^by\.?u/i],
  DATA: [/^telkomsel/i, /^indosat/i, /^xl$/i, /^axis/i, /^3 data|^3$/i, /^smartfren/i, /^by\.?u/i],
  PLN_PRA: [/^pln/i],
  EWALLET: [/^dana$/i, /^gopay customer/i, /^ovo$/i, /^shopeepay customer/i, /^linkaja/i, /^astrapay/i, /^doku$/i, /^grab customer/i, /^maxim customer/i, /^sakuku/i, /^i\.?saku/i],
  GAME: [
    /^mobile legends \(id\)/i,
    /^free fire \(id\)/i,
    /^free fire \(global\)/i,
    /^pubg mobile/i,
    /^genshin impact/i,
    /^valorant/i,
    /^honor of kings/i,
    /^roblox/i,
    /^honkai/i,
    /^call of duty/i,
    /^arena breakout/i,
    /^fc mobile/i,
  ],
  GIFT_CARD: [
    /^google play \(id\)/i,
    /^app store.*\(id\)/i,
    /^garena shells.*\(id\)/i,
    /^steam/i,
    /^playstation/i,
    /^xbox/i,
    /^roblox/i,
    /^valorant/i,
    /^amazon/i,
  ],
  SOCIAL: [
    /^telegram premium/i,
    /^telegram stars/i,
    /^bigo live$/i,
    /^poppo live/i,
    /^chamet/i,
    /^zepeto/i,
    /^likee/i,
    /^yalla/i,
  ],
  APP: [/^discord nitro/i, /^exitlag/i],
};

export const ppobPrefix = "ppob-";
export function ppobIdFromPayment(orderId) {
  if (typeof orderId !== "string" || !orderId.startsWith(ppobPrefix)) return null;
  const id = orderId.slice(ppobPrefix.length);
  return uuid.test(id) ? id : null;
}

const apiKey = process.env.MELO_API_KEY;
const secretKey = process.env.MELO_SECRET_KEY;
const webhookSecret = process.env.MELO_WEBHOOK_SECRET || "";
const ready = Boolean(apiKey && secretKey);
const ppobOpen = process.env.PPOB_OPEN === "1";
const base = process.env.MELO_API_BASE || "https://api.melostore.id/api/v1/h2h";
const hold = (id) => "ppob:" + id;

let categoriesCache = { expires: 0, brands: [] };
const brandProductsCache = new Map(); // brandId -> { expires, items, forms }

async function provider(path, data) {
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: {
      "X-API-Key": apiKey,
      "X-Secret-Key": secretKey,
      Accept: "application/json",
      ...(data ? { "Content-Type": "application/json" } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(18000),
  });
}

function mapMeloStatus(rawStatus) {
  const s = String(rawStatus || "").toLowerCase();
  if (["pending", "processing", "waiting", "queued", "in_progress"].includes(s))
    return "pending";
  if (["success", "successful", "completed", "done"].includes(s))
    return "successful";
  if (["failed", "fail", "error", "cancelled", "canceled", "rejected"].includes(s))
    return "failed";
  if (["refund", "refunded"].includes(s)) return "refunded";
  return null;
}

function normalizePhoneOperator(brandName) {
  const s = String(brandName || "").trim();
  if (/^3\b|three|tri/i.test(s)) return "Tri";
  if (/telkomsel/i.test(s)) return "Telkomsel";
  if (/by\.?u/i.test(s)) return "by.U";
  if (/indosat/i.test(s)) return "Indosat";
  if (/^xl\b/i.test(s)) return "XL";
  if (/axis/i.test(s)) return "Axis";
  if (/smartfren/i.test(s)) return "Smartfren";
  return s;
}

function brandRank(category, name) {
  const patterns = popularBrandPatterns[category] || [];
  const idx = patterns.findIndex((re) => re.test(name));
  return idx === -1 ? 999 : idx;
}

async function fetchCategoriesIndex(fresh = false) {
  if (!fresh && categoriesCache.brands.length && categoriesCache.expires > Date.now()) {
    return categoriesCache.brands;
  }
  const response = await provider("/pricelists/categories");
  const result = await response.json().catch(() => null);
  const rows = Array.isArray(result?.data) ? result.data : null;
  if (!response.ok || !rows)
    fail(502, "Daftar kategori MeloStore belum dapat dimuat.");
  const brands = rows
    .filter((b) => Number.isInteger(b?.brand_id) && b?.name && b?.category?.slug)
    .map((b) => ({
      id: b.brand_id,
      name: String(b.name).trim(),
      slug: String(b.slug || "").trim(),
      categorySlug: String(b.category.slug || "").trim(),
      categoryName: String(b.category.name || "").trim(),
      types: Array.isArray(b.type)
        ? b.type.map((t) => ({ id: t.id, name: String(t.name || "").trim() }))
        : [],
    }));
  categoriesCache = { expires: Date.now() + 15 * 60000, brands };
  return brands;
}

function filterBrandsForCategory(allBrands, category) {
  const targetSlug = meloCategorySlugByApp[category];
  let list = allBrands.filter((b) => b.categorySlug === targetSlug);
  if (category === "PULSA") {
    list = list.filter(
      (b) =>
        !/digi|umobile/i.test(b.name) &&
        b.types.some((t) => /airtime|pulsa|top up/i.test(t.name)),
    );
  } else if (category === "DATA") {
    list = list.filter(
      (b) =>
        !/digi|umobile/i.test(b.name) &&
        (b.types.some((t) => /data|internet|happy|paket|combo/i.test(t.name)) ||
          /data/i.test(b.name)),
    );
  }
  return list
    .map((b) => ({
      id: b.id,
      name:
        category === "PULSA" || category === "DATA"
          ? normalizePhoneOperator(b.name)
          : b.name,
      rawName: b.name,
      types: b.types,
    }))
    .sort(
      (a, b) =>
        brandRank(category, a.rawName) - brandRank(category, b.rawName) ||
        a.name.localeCompare(b.name),
    );
}

function normalizeInquiryForm(rawForm) {
  if (!rawForm || !Array.isArray(rawForm.fields) || !rawForm.fields.length)
    return null;
  const fields = rawForm.fields.slice(0, 3).map((f, idx) => {
    const rawKey = String(f.key || "").toLowerCase();
    const isZone =
      rawKey.includes("zone") ||
      rawKey.includes("server") ||
      (idx === 1 && !rawKey.includes("target"));
    return {
      role: isZone ? "zone" : idx === 0 ? "target" : "extra",
      key: String(f.key || (isZone ? "zone" : "target")),
      name: String(f.name || (isZone ? "Zone / Server" : "ID / Nomor Tujuan")),
      type:
        f.type === "select"
          ? "select"
          : f.type === "email"
            ? "email"
            : f.type === "numeric" || f.type === "number"
              ? "numeric"
              : "text",
      required: f.required !== false,
      placeholder: String(f.placeholder || f.name || ""),
      options: Array.isArray(f.options)
        ? f.options
            .map((o) =>
              typeof o === "string"
                ? { label: o, value: o }
                : { label: String(o.label ?? o.value ?? ""), value: String(o.value ?? o.label ?? "") },
            )
            .filter((o) => o.value)
        : [],
    };
  });
  const notice =
    typeof rawForm.notice === "string"
      ? rawForm.notice
      : rawForm.notice?.id || rawForm.notice?.en || "";
  return { fields, notice };
}

async function fetchBrandCatalog(brandId, fresh = false) {
  const key = Number(brandId);
  const cached = brandProductsCache.get(key);
  if (!fresh && cached && cached.expires > Date.now()) return cached;

  const response = await provider(`/pricelists?brand_id=${encodeURIComponent(key)}`);
  const result = await response.json().catch(() => null);
  const rows = Array.isArray(result?.data) ? result.data : null;
  if (!response.ok || !rows)
    fail(502, "Daftar produk MeloStore belum dapat dimuat.");

  const rawForms = result?.meta?.inquiry_forms || {};
  const forms = {};
  for (const [fk, fv] of Object.entries(rawForms)) {
    const norm = normalizeInquiryForm(fv);
    if (norm) forms[fk] = norm;
  }

  const items = [];
  for (const row of rows) {
    if (row?.status !== "active") continue;
    const code = typeof row.sku_code === "string" ? row.sku_code.trim() : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const price = Math.ceil(Number(row.price));
    if (!code || !name || !Number.isSafeInteger(price) || price <= 0 || price > 25_000_000)
      continue;
    items.push({
      code,
      name,
      price,
      brandId: Number(row.brand_id || key),
      typeName: String(row.type_name || "").trim(),
      categoryName: String(row.category_name || "").trim(),
      description: row.h2h_description || row.description || "",
      formKey: row.inquiry_form_key || "",
    });
  }

  const entry = { expires: Date.now() + 5 * 60000, items, forms };
  brandProductsCache.set(key, entry);
  return entry;
}

function dedupeItems(list, limit = 60) {
  const best = new Map();
  for (const item of list) {
    const k = `${item.operator || ""}::${item.typeName || ""}::${item.name.toLowerCase()}`;
    const prev = best.get(k);
    if (!prev || item.price < prev.price) best.set(k, item);
  }
  return [...best.values()]
    .sort((a, b) => (a.operator || "").localeCompare(b.operator || "") || a.price - b.price)
    .slice(0, limit);
}

async function loadCategoryProducts(category, requestedBrandId = null, fresh = false) {
  const allBrands = await fetchCategoriesIndex(fresh);
  const brands = filterBrandsForCategory(allBrands, category);

  // Deduplicate operator names for PULSA/DATA (e.g. "3" + "3 Data Happy" -> "Tri")
  if (category === "PULSA" || category === "DATA") {
    const selectedBrands = requestedBrandId
      ? brands.filter((b) => b.id === Number(requestedBrandId))
      : brands;
    const catalogs = await Promise.all(
      selectedBrands.map(async (b) => ({
        brand: b,
        data: await fetchBrandCatalog(b.id, fresh).catch(() => ({ items: [], forms: {} })),
      })),
    );
    const products = [];
    let inquiryForm = null;
    for (const { brand, data } of catalogs) {
      for (const item of data.items) {
        const isAirtime =
          /airtime|pulsa/i.test(item.typeName) || /^pulsa\b/i.test(item.name);
        if (category === "PULSA" && !isAirtime) continue;
        if (category === "DATA" && isAirtime) continue;
        if (!inquiryForm && item.formKey && data.forms[item.formKey]) {
          inquiryForm = data.forms[item.formKey];
        }
        products.push({
          code: item.code,
          name: item.name,
          operator: brand.name,
          brandId: brand.id,
          typeName: item.typeName,
          price: item.price,
          description: item.description,
        });
      }
    }
    // Keep up to 18 per operator sorted by price
    const byOp = new Map();
    const out = [];
    for (const item of dedupeItems(products, 300)) {
      const c = byOp.get(item.operator) || 0;
      if (c >= 18) continue;
      byOp.set(item.operator, c + 1);
      out.push(item);
    }
    return {
      brands: brands.map((b) => ({ id: b.id, name: b.name })),
      activeBrandId: requestedBrandId ? Number(requestedBrandId) : null,
      inquiryForm,
      products: out,
    };
  }

  // Single-brand-at-a-time for PLN_PRA, EWALLET, GAME, GIFT_CARD, SOCIAL, APP
  const activeBrand =
    brands.find((b) => b.id === Number(requestedBrandId)) || brands[0] || null;
  if (!activeBrand) {
    return { brands: [], activeBrandId: null, inquiryForm: null, products: [] };
  }
  const cat = await fetchBrandCatalog(activeBrand.id, fresh);
  const products = dedupeItems(
    cat.items.map((item) => ({
      code: item.code,
      name: item.name,
      operator: activeBrand.name,
      brandId: activeBrand.id,
      typeName: item.typeName,
      price: item.price,
      description: item.description,
      formKey: item.formKey,
    })),
    80,
  );
  const primaryFormKey = products[0]?.formKey || Object.keys(cat.forms)[0] || "";
  const inquiryForm = cat.forms[primaryFormKey] || Object.values(cat.forms)[0] || null;

  return {
    brands: brands.map((b) => ({ id: b.id, name: b.name })),
    activeBrandId: activeBrand.id,
    inquiryForm,
    products: products.map(({ formKey: _fk, ...rest }) => rest),
  };
}

ppob.get("/products", async (req, res) => {
  const category = req.query.category;
  if (!categories.includes(category)) fail(400, "Pilih layanan digital.");
  const brandId = req.query.brandId ? Number(req.query.brandId) : null;
  if (brandId !== null && (!Number.isInteger(brandId) || brandId < 1))
    fail(400, "Brand tidak valid.");
  const methods = [
    { id: "wallet", label: "Saldo Wallet", group: "ewallet" },
    ...(midtransReady ? paymentMethods : []),
  ];
  if (!ready) {
    return res.json({
      available: false,
      midtransReady,
      methods,
      brands: [],
      activeBrandId: null,
      inquiryForm: null,
      products: [],
    });
  }
  const data = await loadCategoryProducts(category, brandId, false);
  res.json({
    available: true,
    midtransReady,
    methods,
    ...data,
  });
});

async function saveResult(id, payload, definitiveFailure = false) {
  return transaction(async (client) => {
    const {
      rows: [order],
    } = await client.query(
      "SELECT * FROM lapakserbada.ppob_orders WHERE id=$1 FOR UPDATE",
      [id],
    );
    if (!order || ["failed", "refunded"].includes(order.status))
      return order?.status;
    const providerId =
      payload?.id || payload?.trx_id || payload?.uuid || payload?.reference_id || null;
    const sn =
      payload?.sn || payload?.serial_number || payload?.token || null;
    const state = definitiveFailure ? "failed" : mapMeloStatus(payload?.status);
    if (!state) fail(502, "Status transaksi digital belum terkonfirmasi.");
    if (order.status === "successful" && state !== "refunded")
      return order.status;
    const balance = hold(id);
    const entries = [];
    if (state === "successful")
      entries.push(
        transfer("ppob_payment", id, balance, "melostore", order.price),
      );
    if (["failed", "refunded"].includes(state))
      entries.push(
        transfer(
          "ppob_refund",
          id,
          order.status === "successful" ? "melostore" : balance,
          userWallet(order.customer),
          order.price,
        ),
      );
    await postTransfers(client, entries);
    await client.query(
      `UPDATE lapakserbada.ppob_orders SET status=$2,provider_id=COALESCE($3,provider_id),
      serial_number=COALESCE(NULLIF($4,''),serial_number),checked_at=now() WHERE id=$1`,
      [id, state, providerId ? String(providerId) : null, sn ? String(sn) : null],
    );
    if (state !== "pending")
      await notify(
        client,
        order.customer,
        "ppob:" + id + ":" + state,
        state === "successful"
          ? order.product_name + " berhasil diproses."
          : "Transaksi " +
              order.product_name +
              " gagal diproses. Saldo kembali ke Wallet.",
      );
    return state;
  });
}

function parseMeloTarget(recipient) {
  const raw = String(recipient || "").trim();
  const paren = /^(.+?)\s*\(([^()]+)\)$/.exec(raw);
  if (paren) {
    return {
      customer_target: paren[1].trim(),
      customer_target_zone: paren[2].trim(),
    };
  }
  return { customer_target: raw };
}

async function sendOrder(order) {
  const {
    rows: [claim],
  } = await query(
    `WITH prev AS (
      SELECT id,sent_at FROM lapakserbada.ppob_orders WHERE id=$1 FOR UPDATE
    )
    UPDATE lapakserbada.ppob_orders o SET sent_at=now(),checked_at=now()
    FROM prev WHERE o.id=prev.id AND o.status='pending' AND o.provider_id IS NULL
      AND (prev.sent_at IS NULL OR prev.sent_at<now()-interval '2 minutes')
    RETURNING prev.sent_at IS NULL AS first`,
    [order.id],
  );
  if (!claim) return "pending";
  const target = parseMeloTarget(order.recipient);
  const response = await provider("/transaction", {
    sku_code: order.product_code,
    ...target,
    buyer_trx_id: order.id,
  }).catch(() => null);
  if (!response) return "pending";
  const payload = await response.json().catch(() => null);
  const data = payload?.data || payload;
  const accepted =
    response.ok &&
    (payload?.success === true ||
      (data?.status && (claim.first || payload?.success !== false)));
  if (!accepted) {
    console.error(
      "PPOB MeloStore error:",
      order.id,
      response.status,
      JSON.stringify(payload || {}).slice(0, 300),
    );
  }
  try {
    if (accepted) {
      const saved = await saveResult(order.id, data);
      // MeloStore sandbox & fast orders settle within ~1.5s after queuing
      if (saved === "pending") {
        await new Promise((r) => setTimeout(r, 1800));
        const polled = await provider(
          "/transaction/" + encodeURIComponent(order.id),
        ).catch(() => null);
        if (polled?.ok) {
          const pollJson = await polled.json().catch(() => null);
          const pollData = pollJson?.data || pollJson;
          if (pollData?.status) return await saveResult(order.id, pollData);
        }
      }
      return saved;
    }
    if (claim.first && [400, 402, 404, 422].includes(response.status))
      return await saveResult(order.id, null, true);
  } catch (error) {
    console.error("PPOB status belum terbaca:", order.id, error.message);
    return "pending";
  }
  if (!claim.first)
    console.error(
      "PPOB kirim ulang ditolak penyedia, cek manual di dashboard MeloStore:",
      order.id,
      response.status,
    );
  return "pending";
}

async function refreshOrder(order) {
  if (!order.provider_id && !order.sent_at) return sendOrder(order);
  const lookupIds = [order.id, order.provider_id].filter(Boolean);
  for (const lookupId of lookupIds) {
    const response = await provider(
      "/transaction/" + encodeURIComponent(lookupId),
    ).catch(() => null);
    if (!response?.ok) continue;
    const result = await response.json().catch(() => null);
    const data = result?.data || result;
    if (data?.status) return saveResult(order.id, data);
  }
  if (!order.provider_id) return sendOrder(order);
  return order.status;
}

ppob.get("/orders", async (req, res) => {
  const user = await needUser(req);
  const { rows } = await query(
    `SELECT id,product_name,category,recipient,price,status,payment_method,payment_url,serial_number,created_at FROM lapakserbada.ppob_orders
    WHERE customer=$1 ORDER BY created_at DESC LIMIT 35`,
    [user.id],
  );
  res.json({ orders: rows });
});

export async function reconcilePpobPayment(order, { allowLatePaid = false } = {}) {
  const canCheckLate =
    allowLatePaid && ["expired", "cancelled"].includes(order.status);
  if ((order.status !== "unpaid" && !canCheckLate) || !midtransReady)
    return order.status;
  const status = await paymentStatus({
    id: ppobPrefix + order.id,
    total: order.price,
  });
  if (canCheckLate && status !== "paid") return order.status;
  const expired =
    order.status === "unpaid" &&
    status === "missing" &&
    Date.now() - new Date(order.created_at).getTime() > 17 * 60000;
  const next = expired ? "expired" : status;
  if (!["paid", "expired", "cancelled"].includes(next)) return order.status;

  const transitioned = await transaction(async (client) => {
    const targetStatus = next === "paid" ? "pending" : next;
    const {
      rows: [updated],
    } = await client.query(
      canCheckLate
        ? `UPDATE lapakserbada.ppob_orders SET status='pending', checked_at=now()
           WHERE id=$1 AND status IN ('expired','cancelled') RETURNING *`
        : `UPDATE lapakserbada.ppob_orders SET status=$2, checked_at=now()
           WHERE id=$1 AND status='unpaid' RETURNING *`,
      canCheckLate ? [order.id] : [order.id, targetStatus],
    );
    if (!updated) {
      const {
        rows: [latest],
      } = await client.query(
        "SELECT status FROM lapakserbada.ppob_orders WHERE id=$1",
        [order.id],
      );
      return { status: latest?.status || order.status, dispatch: null };
    }
    if (next === "paid") {
      await postTransfers(client, [
        transfer("ppob_hold", order.id, "midtrans", hold(order.id), updated.price),
      ]);
      return { status: "pending", dispatch: updated };
    }
    return { status: targetStatus, dispatch: null };
  });

  if (transitioned.dispatch) {
    return sendOrder(transitioned.dispatch);
  }
  return transitioned.status;
}

ppob.post("/orders/:id/check", async (req, res) => {
  const user = await needUser(req);
  if (!ready) fail(503, "Layanan digital belum tersedia.");
  if (!uuid.test(req.params.id)) fail(404, "Transaksi tidak ditemukan.");
  await limit("ppob-check:" + user.id, 30, 15);
  const {
    rows: [order],
  } = await query(
    "SELECT * FROM lapakserbada.ppob_orders WHERE id=$1 AND customer=$2",
    [req.params.id, user.id],
  );
  if (!order) fail(404, "Transaksi tidak ditemukan.");
  if (order.status === "unpaid") {
    const next = await reconcilePpobPayment(order).catch(() => order.status);
    return res.json({ status: next });
  }
  if (order.status !== "pending") return res.json({ status: order.status });
  const next = await refreshOrder(order).catch(() => order.status);
  res.json({ status: next });
});

ppob.post("/orders", async (req, res) => {
  const user = await needUser(req);
  if (!ready) fail(503, "Layanan digital belum tersedia.");
  const { id, category, code, amount } = req.body || {};
  const brandId = req.body?.brandId ? Number(req.body.brandId) : null;
  const requestedMethod = clean(req.body?.method || "wallet", 32) || "wallet";
  const validMethod =
    requestedMethod === "wallet" ||
    paymentMethods.some((m) => m.id === requestedMethod);
  if (!validMethod) fail(400, "Pilih metode pembayaran yang valid.");
  if (requestedMethod !== "wallet" && !midtransReady)
    fail(503, "Pembayaran Midtrans belum tersedia.");

  const rawRecipient = clean(req.body?.recipient, 64);
  const rawZone = clean(req.body?.recipientZone || "", 32);
  const storedRecipient = rawZone ? `${rawRecipient} (${rawZone})` : rawRecipient;

  const validTarget =
    category === "PLN_PRA"
      ? /^\d{11,12}$/.test(rawRecipient)
      : category === "PULSA" || category === "DATA"
        ? /^08\d{7,12}$/.test(rawRecipient)
        : category === "EWALLET"
          ? /^[A-Za-z0-9_.\-+@ ]{5,32}$/.test(rawRecipient)
          : /^[A-Za-z0-9_.\-+@() ]{2,64}$/.test(rawRecipient);

  if (
    typeof id !== "string" ||
    !uuid.test(id) ||
    !categories.includes(category) ||
    !validTarget ||
    storedRecipient.length > 96 ||
    typeof code !== "string" ||
    !code ||
    code.length > 100
  )
    fail(400, "Periksa produk dan data tujuan.");
  if (!ppobOpen && user.role !== "admin")
    fail(403, "Layanan digital sedang dalam uji coba terbatas.");
  await limit("purchase-ppob:" + user.id, 12, 15);

  const catalogData = await loadCategoryProducts(category, brandId, false);
  const product = catalogData.products.find((item) => item.code === code);

  const createdOrder = await transaction(async (client) => {
    const {
      rows: [existing],
    } = await client.query(
      "SELECT * FROM lapakserbada.ppob_orders WHERE id=$1",
      [id],
    );
    if (existing) {
      if (
        existing.customer !== user.id ||
        existing.recipient !== storedRecipient ||
        existing.product_code !== code ||
        existing.price !== amount ||
        existing.payment_method !== requestedMethod
      )
        fail(409, "Rincian transaksi sudah berubah.");
      return { existed: true, order: existing };
    }
    if (!product || amount !== product.price)
      fail(409, "Harga atau produk berubah. Pilih kembali dari daftar.");
    const initialStatus = requestedMethod === "wallet" ? "pending" : "unpaid";
    const {
      rows: [inserted],
    } = await client.query(
      `INSERT INTO lapakserbada.ppob_orders(id,customer,product_code,product_name,category,recipient,price,status,payment_method,checked_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now()) ON CONFLICT DO NOTHING RETURNING *`,
      [
        id,
        user.id,
        code,
        `${product.operator ? product.operator + " · " : ""}${product.name}`.slice(0, 120),
        category,
        storedRecipient,
        amount,
        initialStatus,
        requestedMethod,
      ],
    );
    if (!inserted) fail(409, "Transaksi sudah dibuat. Periksa riwayat.");
    if (requestedMethod === "wallet") {
      await postTransfers(client, [
        transfer("ppob_hold", id, userWallet(user.id), hold(id), amount),
      ]);
    }
    return { existed: false, order: inserted };
  });

  if (requestedMethod === "wallet") {
    const result = !createdOrder.existed
      ? await sendOrder({
          id,
          category,
          product_code: code,
          recipient: storedRecipient,
        })
      : createdOrder.order.status;
    return res
      .status(createdOrder.existed ? 200 : 201)
      .json({ id, status: result, method: "wallet" });
  }

  if (createdOrder.existed && createdOrder.order.status !== "unpaid") {
    return res.status(200).json({
      id,
      status: createdOrder.order.status,
      method: createdOrder.order.payment_method,
    });
  }
  if (createdOrder.order.payment_url) {
    return res.status(200).json({
      id,
      status: createdOrder.order.status,
      method: createdOrder.order.payment_method,
      paymentUrl: createdOrder.order.payment_url,
    });
  }
  const slug = categorySlug[category] || "pulsa";
  const returnUrl = `${(process.env.PUBLIC_ORIGIN || "").replace(/\/+$/, "")}/digital/${slug}?ppob=${encodeURIComponent(id)}`;
  const snap = await snapPayment({
    transaction_details: {
      order_id: ppobPrefix + id,
      gross_amount: amount,
    },
    enabled_payments: [requestedMethod],
    item_details: [
      {
        id: code.slice(0, 50),
        price: amount,
        quantity: 1,
        name: createdOrder.order.product_name.slice(0, 50),
      },
    ],
    customer_details: {
      first_name: user.name.slice(0, 50),
      email: user.email,
    },
    expiry: { unit: "minutes", duration: 15 },
    callbacks: {
      finish: returnUrl,
      error: returnUrl,
      pending: returnUrl,
    },
  });
  if (!snap.url) {
    await query(
      "UPDATE lapakserbada.ppob_orders SET status='cancelled' WHERE id=$1 AND status='unpaid'",
      [id],
    ).catch(() => {});
    fail(502, "Pembayaran Midtrans belum dapat dibuat. Coba metode lain.");
  }
  await query(
    "UPDATE lapakserbada.ppob_orders SET payment_url=$2 WHERE id=$1",
    [id, snap.url],
  );
  return res.status(201).json({
    id,
    status: "unpaid",
    method: requestedMethod,
    paymentUrl: snap.url,
  });
});

export async function handleMeloWebhook(req, res) {
  if (!webhookSecret) fail(503, "Webhook MeloStore belum dikonfigurasi.");
  const headerSig = String(
    req.get("X-H2H-Signature") || req.get("X-Melo-Signature") || "",
  )
    .trim()
    .replace(/^sha256=/i, "");
  if (!req.rawBody || !headerSig)
    fail(403, "Tanda tangan webhook tidak valid.");
  const expected = createHmac("sha256", webhookSecret)
    .update(req.rawBody)
    .digest("hex");
  if (!equal(headerSig.toLowerCase(), expected.toLowerCase()))
    fail(403, "Tanda tangan webhook tidak valid.");
  const payload = req.body?.data || req.body || {};
  const orderId = payload.buyer_trx_id || req.body?.buyer_trx_id;
  if (typeof orderId !== "string" || !uuid.test(orderId))
    return res.json({ ok: true });
  await saveResult(orderId, payload);
  res.json({ ok: true });
}

ppob.post("/webhook", handleMeloWebhook);

export async function reconcilePpobOrders() {
  if (!ready) return;
  const { rows } =
    await query(`UPDATE lapakserbada.ppob_orders SET checked_at=now() WHERE id IN (
    SELECT id FROM lapakserbada.ppob_orders
    WHERE (status='unpaid' AND (checked_at IS NULL OR checked_at<now()-interval '1 minute'))
      OR (status='pending' AND (checked_at IS NULL OR checked_at<now()-interval '1 minute'))
      OR (status='successful' AND provider_id IS NOT NULL AND created_at>now()-interval '7 days'
        AND (checked_at IS NULL OR checked_at<now()-interval '1 hour'))
    ORDER BY checked_at NULLS FIRST LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING *`);
  const checks = await Promise.allSettled(
    rows.map((order) =>
      order.status === "unpaid"
        ? reconcilePpobPayment(order)
        : refreshOrder(order),
    ),
  );
  for (const result of checks) {
    if (result.status === "rejected")
      console.error(
        "Rekonsiliasi PPOB:",
        result.reason.code || result.reason.name,
      );
  }
}

export function startPpobChecks() {
  if (!ready) return;
  setInterval(async () => {
    try {
      await reconcilePpobOrders();
    } catch (error) {
      console.error("Status PPOB:", error.code || error.name);
    }
  }, 60000).unref();
}
