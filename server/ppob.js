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
const categories = ["PULSA", "DATA", "PLN_PRA", "EWALLET", "GAME"];
const categorySlug = {
  PULSA: "pulsa",
  DATA: "paket-data",
  PLN_PRA: "token-pln",
  EWALLET: "ewallet",
  GAME: "game",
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
// Midtrans di aplikasi ini selalu mode sandbox (uang uji), sedangkan MeloStore
// memotong deposit asli. Selama itu berlaku, pembelian PPOB dibatasi untuk admin
// kecuali PPOB_OPEN=1 diset secara sadar.
const ppobOpen = process.env.PPOB_OPEN === "1";
const base = process.env.MELO_API_BASE || "https://api.melostore.id/api/v1/h2h";
const hold = (id) => "ppob:" + id;
let catalogCache = { expires: 0, byCategory: null };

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

function inferOperator(skuCode, name) {
  const text = `${skuCode || ""} ${name || ""}`.toLowerCase();
  if (/(^|[^a-z])(tsel|telkomsel|simpati|as\b)/.test(text)) return "Telkomsel";
  if (/(^|[^a-z])(byu|by\.u)/.test(text)) return "by.U";
  if (/(^|[^a-z])(isat|indosat|im3|mentari)/.test(text)) return "Indosat";
  if (/(^|[^a-z])(xl|xrs|xla|xlp)/.test(text)) return "XL";
  if (/(^|[^a-z])(axis|axs)/.test(text)) return "Axis";
  if (/(^|[^a-z])(tri|three|3id)/.test(text)) return "Tri";
  if (/(^|[^a-z])(sf|smartfren|smart)/.test(text)) return "Smartfren";
  return "Lainnya";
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

function inferEwallet(skuCode, name, typeName) {
  const text = `${skuCode || ""} ${name || ""} ${typeName || ""}`.toLowerCase();
  if (/dana/.test(text)) return "DANA";
  if (/gopay|gojek/.test(text)) return "GoPay";
  if (/ovo/.test(text)) return "OVO";
  if (/shopee/.test(text)) return "ShopeePay";
  if (/linkaja/.test(text)) return "LinkAja";
  return "";
}

function inferGame(skuCode, name, typeName) {
  const text = `${skuCode || ""} ${name || ""} ${typeName || ""}`.toLowerCase();
  if (/^ml|mobile legend/.test(text)) return "Mobile Legends";
  if (/^ff|free fire/.test(text)) return "Free Fire";
  if (/pubg/.test(text)) return "PUBG Mobile";
  if (/valorant|^val/.test(text)) return "Valorant";
  if (/genshin|^gi/.test(text)) return "Genshin Impact";
  if (/roblox/.test(text)) return "Roblox";
  return "";
}

async function priceList(category, fresh = false) {
  if (!fresh && catalogCache.byCategory && catalogCache.expires > Date.now()) {
    return catalogCache.byCategory[category] || [];
  }
  const response = await provider("/pricelists");
  const result = await response.json().catch(() => null);
  const rows = Array.isArray(result?.data) ? result.data : null;
  if (!response.ok || !rows)
    fail(502, "Daftar harga MeloStore belum dapat dimuat.");

  const pulsa = [];
  const data = [];
  const pln = [];
  const ewallet = [];
  const game = [];
  for (const row of rows) {
    if (row?.status !== "active") continue;
    const code = typeof row.sku_code === "string" ? row.sku_code.trim() : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const price = Math.ceil(Number(row.price));
    if (!code || !name || !Number.isSafeInteger(price) || price <= 0 || price > 10_000_000)
      continue;
    const cat = String(row.category_name || "");
    const type = String(row.type_name || "");
    if (cat === "PLN") {
      if (/prepaid|token/i.test(type) || /pln/i.test(name)) {
        pln.push({ code, name, operator: "PLN", price });
      }
    } else if (/pulsa|airtime/i.test(cat)) {
      const operator = inferOperator(code, name);
      if (/airtime/i.test(type) || /^pulsa\b/i.test(name)) {
        pulsa.push({ code, name, operator, price });
      } else {
        data.push({ code, name, operator, price });
      }
    } else if (/ewallet/i.test(cat)) {
      const operator = inferEwallet(code, name, type);
      if (operator) ewallet.push({ code, name, operator, price });
    } else if (cat === "Game") {
      const operator = inferGame(code, name, type);
      if (operator) game.push({ code, name, operator, price });
    }
  }
  const sortFn = (a, b) =>
    (a.operator || "").localeCompare(b.operator || "") || a.price - b.price;
  const dedupeBest = (list, limitPerOp = 18) => {
    const best = new Map();
    for (const item of list) {
      const key = `${item.operator}::${item.name.toLowerCase()}`;
      const prev = best.get(key);
      if (!prev || item.price < prev.price) best.set(key, item);
    }
    const perOp = new Map();
    const out = [];
    for (const item of [...best.values()].sort(sortFn)) {
      const c = perOp.get(item.operator) || 0;
      if (c >= limitPerOp) continue;
      perOp.set(item.operator, c + 1);
      out.push(item);
    }
    return out;
  };
  const byCategory = {
    PULSA: dedupeBest(pulsa, 14),
    DATA: dedupeBest(data, 14),
    PLN_PRA: dedupeBest(pln, 12),
    EWALLET: dedupeBest(ewallet, 12),
    GAME: dedupeBest(game, 12),
  };
  catalogCache = { expires: Date.now() + 5 * 60000, byCategory };
  return byCategory[category] || [];
}

ppob.get("/products", async (req, res) => {
  const category = req.query.category;
  if (!categories.includes(category)) fail(400, "Pilih layanan digital.");
  res.json({
    available: ready,
    midtransReady,
    methods: [
      { id: "wallet", label: "Saldo Wallet", group: "ewallet" },
      ...(midtransReady ? paymentMethods : []),
    ],
    products: ready ? await priceList(category) : [],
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
      serial_number=COALESCE($4,serial_number),checked_at=now() WHERE id=$1`,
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
              " berakhir. Saldo kembali ke Wallet.",
      );
    return state;
  });
}

function parseMeloTarget(category, recipient) {
  const raw = String(recipient || "").trim();
  if (category === "GAME") {
    const paren = /^([A-Za-z0-9_.-]+)\s*\(([A-Za-z0-9_.-]+)\)$/.exec(raw);
    if (paren) return { customer_target: paren[1], customer_target_zone: paren[2] };
    const spaced = /^([A-Za-z0-9_.-]+)\s+([A-Za-z0-9_.-]+)$/.exec(raw);
    if (spaced) return { customer_target: spaced[1], customer_target_zone: spaced[2] };
  }
  return { customer_target: raw };
}

async function sendOrder(order) {
  // Klaim pengiriman secara atomik: mencegah dua pengiriman bersamaan dan
  // menandai apakah ini pengiriman pertama. Hanya penolakan pada pengiriman
  // pertama yang boleh dianggap gagal final (refund). Penolakan pada kirim ulang
  // bisa berarti "buyer_trx_id sudah dipakai" padahal transaksi pertama diproses.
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
  const target = parseMeloTarget(order.category, order.recipient);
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
    if (accepted) return await saveResult(order.id, data);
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
  await limit("ppob-check:" + user.id, 20, 15);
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
  const requestedMethod = clean(req.body?.method || "wallet", 32) || "wallet";
  const validMethod =
    requestedMethod === "wallet" ||
    paymentMethods.some((m) => m.id === requestedMethod);
  if (!validMethod) fail(400, "Pilih metode pembayaran yang valid.");
  if (requestedMethod !== "wallet" && !midtransReady)
    fail(503, "Pembayaran Midtrans belum tersedia.");

  const recipient = clean(req.body?.recipient, 32);
  const recipientPattern =
    category === "PLN_PRA"
      ? /^\d{11,12}$/
      : category === "GAME"
        ? /^[A-Za-z0-9_.\-() ]{4,32}$/
        : /^08\d{7,12}$/;
  if (
    typeof id !== "string" ||
    !uuid.test(id) ||
    !categories.includes(category) ||
    !recipientPattern.test(recipient) ||
    typeof code !== "string" ||
    !code ||
    code.length > 100
  )
    fail(400, "Periksa produk dan nomor tujuan.");
  if (!ppobOpen && user.role !== "admin")
    fail(403, "Layanan digital sedang dalam uji coba terbatas.");
  await limit("purchase-ppob:" + user.id, 12, 15);

  // Ambil katalog di luar transaksi DB agar koneksi tidak tertahan saat
  // menunggu API penyedia (hingga 18 detik).
  const products = await priceList(category, false);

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
        existing.recipient !== recipient ||
        existing.product_code !== code ||
        existing.price !== amount ||
        existing.payment_method !== requestedMethod
      )
        fail(409, "Rincian transaksi sudah berubah.");
      return { existed: true, order: existing };
    }
    const product = products.find((item) => item.code === code);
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
        product.name,
        category,
        recipient,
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
      ? await sendOrder({ id, category, product_code: code, recipient })
      : createdOrder.order.status;
    return res
      .status(createdOrder.existed ? 200 : 201)
      .json({ id, status: result, method: "wallet" });
  }

  // Midtrans Snap payment flow for PPOB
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
      OR (status='pending' AND (checked_at IS NULL OR checked_at<now()-interval '2 minutes'))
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
