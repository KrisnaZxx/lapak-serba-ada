import { createHash, randomUUID } from "node:crypto";
import { raw, Router } from "express";
import { notify, pool, query, transaction } from "./db.js";
import { checkWebhook, clean, fail, limit, needUser } from "./security.js";
import { productImageSize, validPhoto } from "./images.js";
import { readPhoto, savePhoto, storageConfigured } from "./storage.js";
import {
  addressWithRegion,
  comparableRegion,
  regionLocation,
} from "./regions.js";
import { availableVouchers, calculateVoucher, voucherCode } from "./vouchers.js";
import { basket, closeStock, quoteItems, reserveStock } from "./inventory.js";
import { affiliatesFor } from "./merchandising.js";
import {
  completeOrder,
  fundPaidOrders,
  refundEscrow,
  saleFinancials,
} from "./order-settlement.js";
import {
  midtransApi,
  midtransApp,
  midtransAuth,
  midtransReady,
  paymentMethods,
  paymentStatus,
  snapPayment,
  verifyMidtransNotification,
} from "./midtrans.js";
import {
  reconcileTopup,
  topupIdFromPayment,
  userWallet,
  walletBalance,
} from "./wallet.js";
import { ppobIdFromPayment, reconcilePpobPayment } from "./ppob.js";

export const checkout = Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shippingKey = process.env.ONGKIRHUB_API_KEY;
const methods = [
  { id: "wallet", label: "Saldo Wallet", group: "ewallet" },
  ...paymentMethods,
];

const locationFields = [
  "province",
  "city",
  "district",
  "subdistrict",
  "zipcode",
];

async function providerLocation(location) {
  if (!shippingKey) return location;
  try {
    const params = new URLSearchParams({
      q: location.zipcode,
      province: location.province,
      limit: "50",
    });
    const response = await fetch(
      "https://api.ongkirhub.com/v1/locations?" + params,
      {
        headers: { Authorization: "Bearer " + shippingKey },
        signal: AbortSignal.timeout(2500),
      },
    );
    if (!response.ok) return location;
    const { data } = await response.json();
    const match = data?.find((row) =>
      locationFields.every(
        (field) =>
          comparableRegion(row[field], field) ===
          comparableRegion(location[field], field),
      ),
    );
    return match
      ? Object.fromEntries(locationFields.map((field) => [field, match[field]]))
      : location;
  } catch {
    return location;
  }
}

export async function shippingAddress(data) {
  const selected = regionLocation(data?.regionCode);
  if (data?.regionCode !== undefined && !selected)
    fail(400, "Pilih provinsi hingga kelurahan atau desa.");
  const location =
    selected ||
    Object.fromEntries(
      locationFields.map((field) => [field, clean(data?.[field], 80)]),
    );
  const address = {
    name: clean(data?.name, 80),
    phone: clean(data?.phone, 18),
    address: clean(data?.address, 250),
    location,
  };
  if (
    !address.name ||
    !/^\+?\d{8,16}$/.test(address.phone) ||
    address.address.length < 8 ||
    Object.values(location).some((value) => !value) ||
    !/^\d{5}$/.test(location.zipcode)
  )
    fail(400, "Lengkapi kontak dan alamat pengiriman.");
  return selected
    ? { ...address, location: await providerLocation(location) }
    : address;
}

function deliveryEstimate(estimate) {
  const unit = { DAY: "hari", HOUR: "jam", MINUTE: "menit" }[estimate?.unit];
  if (
    !unit ||
    !Number.isInteger(estimate.min) ||
    !Number.isInteger(estimate.max)
  )
    return null;
  const range =
    estimate.min === estimate.max
      ? String(estimate.min)
      : `${estimate.min} sampai ${estimate.max}`;
  return `${range} ${unit}`;
}

checkout.get("/options", async (req, res) => {
  const user = await needUser(req);
  const { rows: addresses } = await query(
    "SELECT id,label,address,is_default FROM lapakserbada.addresses WHERE owner=$1 ORDER BY is_default DESC,created_at ASC",
    [user.id],
  );
  res.json({
    addresses: addresses.map((entry) => ({
      ...entry,
      address: addressWithRegion(entry.address),
    })),
    methods: methods.filter(({ id }) => id === "wallet" || midtransReady),
    walletBalance: await walletBalance(userWallet(user.id)),
  });
});

checkout.post("/addresses", async (req, res) => {
  const user = await needUser(req);
  const id = req.body?.id;
  const label = clean(req.body?.label, 30);
  const isDefault = req.body?.isDefault === true;
  if (!label || (id && !uuid.test(id))) fail(400, "Alamat tidak valid.");
  await limit("address-save:" + user.id, 30, 15);
  const address = await shippingAddress(req.body?.address);
  const addressId = id || randomUUID();
  await transaction(async (client) => {
    await client.query(
      "SELECT id FROM lapakserbada.users WHERE id=$1 FOR UPDATE",
      [user.id],
    );
    if (id) {
      if (isDefault) {
        await client.query(
          "UPDATE lapakserbada.addresses SET is_default=false WHERE owner=$1",
          [user.id],
        );
      }
      const result = await client.query(
        `UPDATE lapakserbada.addresses SET label=$3,address=$4${isDefault ? ",is_default=true" : ""} WHERE id=$1 AND owner=$2`,
        [id, user.id, label, address],
      );
      if (!result.rowCount) fail(404, "Alamat tidak ditemukan.");
    } else {
      const {
        rows: [count],
      } = await client.query(
        "SELECT count(*)::int AS size FROM lapakserbada.addresses WHERE owner=$1",
        [user.id],
      );
      if (count.size >= 10) fail(409, "Batas 10 alamat tercapai.");
      const makeDefault = isDefault || count.size === 0;
      if (makeDefault) {
        await client.query(
          "UPDATE lapakserbada.addresses SET is_default=false WHERE owner=$1",
          [user.id],
        );
      }
      await client.query(
        "INSERT INTO lapakserbada.addresses(id,owner,label,address,is_default) VALUES($1,$2,$3,$4,$5)",
        [addressId, user.id, label, address, makeDefault],
      );
    }
  });
  res.json({ id: addressId });
});

checkout.post("/addresses/:id/default", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Alamat tidak ditemukan.");
  await transaction(async (client) => {
    const exists = await client.query(
      "SELECT id FROM lapakserbada.addresses WHERE id=$1 AND owner=$2",
      [req.params.id, user.id],
    );
    if (!exists.rowCount) fail(404, "Alamat tidak ditemukan.");
    await client.query(
      "UPDATE lapakserbada.addresses SET is_default=false WHERE owner=$1",
      [user.id],
    );
    await client.query(
      "UPDATE lapakserbada.addresses SET is_default=true WHERE id=$1 AND owner=$2",
      [req.params.id, user.id],
    );
  });
  res.json({ ok: true });
});

checkout.post("/addresses/:id/remove", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Alamat tidak ditemukan.");
  await query("DELETE FROM lapakserbada.addresses WHERE id=$1 AND owner=$2", [
    req.params.id,
    user.id,
  ]);
  res.json({ ok: true });
});

checkout.post("/quotes", async (req, res) => {
  const user = await needUser(req);
  if (!shippingKey?.startsWith("ohk_test_"))
    fail(503, "Layanan transaksi belum tersedia.");
  await limit("shipping:" + user.id, 15, 15);
  const addressId = req.body?.addressId;
  if (typeof addressId !== "string" || !uuid.test(addressId))
    fail(400, "Pilih alamat tersimpan.");
  const {
    rows: [saved],
  } = await query(
    "SELECT address FROM lapakserbada.addresses WHERE id=$1 AND owner=$2",
    [addressId, user.id],
  );
  if (!saved) fail(404, "Alamat tidak ditemukan.");
  const receiver = saved.address;
  const { seller, items } = await quoteItems(basket(req.body?.items));
  if (
    items.reduce((sum, item) => sum + item.price * item.quantity, 0) > 100000000
  )
    fail(400, "Nilai pesanan di luar batas pembayaran.");
  const requestId = randomUUID();
  const response = await fetch("https://api.ongkirhub.com/v1/rates", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + shippingKey,
      "Content-Type": "application/json",
      "Idempotency-Key": requestId,
    },
    body: JSON.stringify({
      sender: seller.sender,
      receiver,
      pickupType: "DROP",
      items: parcelItems(items),
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok)
    fail(502, "Ongkir belum dapat dihitung. Periksa alamat dan coba lagi.");
  const quote = await response.json().catch(() => ({}));
  const rates = (quote.rates || [])
    .filter(
      (rate) =>
        /^[\w-]{1,64}$/.test(rate.rateCode) &&
        Number.isSafeInteger(rate.price?.total) &&
        rate.price.total >= 0,
    )
    .map((rate) => ({
      code: rate.rateCode,
      courier: rate.courierName,
      service: rate.serviceName,
      cost: rate.price.total,
      etd: deliveryEstimate(rate.etd),
      courierCode: rate.courierCode,
    }))
    .sort((a, b) => a.cost - b.cost);
  if (
    quote.livemode !== false ||
    !quote.id ||
    !rates.length ||
    !Number.isFinite(Date.parse(quote.expiresAt))
  )
    fail(409, "Tidak ada layanan kirim untuk alamat itu.");
  await query(
    `INSERT INTO lapakserbada.quotes(id,customer,seller,items,receiver,provider_id,rates,expires_at,sender,address_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      requestId,
      user.id,
      seller.owner,
      JSON.stringify(items),
      receiver,
      quote.id,
      JSON.stringify(rates),
      quote.expiresAt,
      seller.sender,
      addressId,
    ],
  );
  res.json({
    quoteId: requestId,
    rates,
    totalWeight: items.reduce((sum, item) => sum + item.weight * item.quantity, 0),
    items: items.map(
      ({ id, variantId, variant, name, price, quantity, flashId }) => ({
        id,
        variantId,
        variant,
        name,
        price,
        quantity,
        flashId,
      }),
    ),
  });
});

checkout.post("/available-vouchers", async (req, res) => {
  const user = await needUser(req);
  const ids = req.body?.quoteIds;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 10 ||
    ids.some((id) => typeof id !== "string" || !uuid.test(id))
  )
    return res.json({ vouchers: [] });
  const { rows } = await query(
    `SELECT id,seller,items FROM lapakserbada.quotes
    WHERE id=ANY($1::uuid[]) AND customer=$2 AND expires_at>now() ORDER BY id`,
    [ids, user.id],
  );
  if (!rows.length) return res.json({ vouchers: [] });
  res.json({ vouchers: await availableVouchers(pool, user.id, rows) });
});

checkout.post("/voucher", async (req, res) => {
  const user = await needUser(req);
  const code = voucherCode(req.body?.code);
  const ids = req.body?.quoteIds;
  if (
    !code ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 10 ||
    ids.some((id) => typeof id !== "string" || !uuid.test(id))
  )
    fail(400, "Masukkan kode voucher dan hitung ongkir.");
  await limit("voucher-check:" + user.id, 30, 15);
  const { rows } = await query(
    `SELECT id,seller,items FROM lapakserbada.quotes
    WHERE id=ANY($1::uuid[]) AND customer=$2 AND expires_at>now() ORDER BY id`,
    [ids, user.id],
  );
  if (
    rows.length !== ids.length ||
    new Set(rows.map(({ seller }) => seller)).size !== rows.length
  )
    fail(409, "Hitung ulang ongkir.");
  const voucher = await calculateVoucher(pool, code, user.id, rows);
  res.json({ code, discount: voucher.total });
});

checkout.post("/orders", async (req, res) => {
  const user = await needUser(req);
  const code = voucherCode(req.body?.voucherCode);
  const choices = req.body?.choices ?? [
    { quoteId: req.body?.quoteId, rateIndex: req.body?.rateIndex },
  ];
  const method = methods.find(({ id }) => id === req.body?.method);
  if (!method) fail(400, "Pilih metode pembayaran.");
  if (
    !Array.isArray(choices) ||
    !choices.length ||
    choices.length > 10 ||
    choices.some(
      (choice) =>
        typeof choice?.quoteId !== "string" ||
        !uuid.test(choice.quoteId) ||
        !Number.isSafeInteger(choice.rateIndex) ||
        choice.rateIndex < 0,
    )
  ) {
    fail(400, "Pilih layanan pengiriman dari setiap toko.");
  }
  const choiceMap = new Map(
    choices.map(({ quoteId, rateIndex }) => [quoteId.toLowerCase(), rateIndex]),
  );
  if (choiceMap.size !== choices.length) fail(400, "Toko sudah dipilih.");
  const walletPayment = method.id === "wallet";
  if (!walletPayment && !midtransReady) fail(503, "Pembayaran belum tersedia.");
  const order = await transaction(async (client) => {
    const quoteIds = [...choiceMap.keys()];
    const { rows: quotes } = await client.query(
      `SELECT q.*,s.name AS shop,s.status AS store_status
      FROM lapakserbada.quotes q JOIN lapakserbada.stores s ON s.owner=q.seller
      WHERE q.id=ANY($1::uuid[]) AND q.customer=$2 ORDER BY q.id FOR UPDATE OF q`,
      [quoteIds, user.id],
    );
    if (quotes.length !== choices.length)
      fail(404, "Penawaran ongkir tidak ditemukan.");
    if (new Set(quotes.map(({ seller }) => seller)).size !== quotes.length)
      fail(400, "Pilih satu pengiriman dari setiap toko.");
    const { rows: existing } = await client.query(
      `SELECT o.id,o.payment_id,o.rate_index,o.status,p.method,v.code,COALESCE(p.payment_url,o.payment_url) AS payment_url
      FROM lapakserbada.orders o LEFT JOIN lapakserbada.payments p ON p.id=o.payment_id
      LEFT JOIN lapakserbada.vouchers v ON v.id=p.voucher_id WHERE o.id=ANY($1::uuid[])`,
      [quoteIds],
    );
    if (existing.length) {
      const first = existing[0];
      if (
        existing.length !== quotes.length ||
        existing.some(
          (item) =>
            (item.status !== "pending" &&
              !(walletPayment && item.status === "paid")) ||
            item.payment_id !== first.payment_id ||
            item.rate_index !== choiceMap.get(item.id) ||
            (item.method && item.method !== method.id) ||
            (item.code || "") !== code,
        ) ||
        (!first.payment_id && existing.length > 1)
      ) {
        fail(409, "Pilihan sudah terhubung ke pesanan. Lihat riwayat pesanan.");
      }
      if (first.payment_id) {
        const {
          rows: [payment],
        } = await client.query(
          "SELECT count(*)::int AS size FROM lapakserbada.orders WHERE payment_id=$1",
          [first.payment_id],
        );
        if (payment.size !== quotes.length)
          fail(409, "Pilihan sudah terhubung ke pembayaran lainnya.");
      }
      return {
        id: first.payment_id || first.id,
        url: first.payment_url,
        status: first.status,
      };
    }
    if (
      new Set(quotes.map((quote) => quote.address_id)).size !== 1 ||
      !quotes[0].address_id
    )
      fail(409, "Hitung ongkir dengan alamat tersimpan.");
    const {
      rows: [saved],
    } = await client.query(
      `SELECT address FROM lapakserbada.addresses
      WHERE id=$1 AND owner=$2 FOR SHARE`,
      [quotes[0].address_id, user.id],
    );
    if (
      !saved ||
      quotes.some(
        (quote) =>
          JSON.stringify(quote.receiver) !== JSON.stringify(saved.address),
      )
    )
      fail(409, "Alamat berubah. Hitung ulang ongkir.");
    const groups = quotes.map((quote) => {
      const index = choiceMap.get(quote.id);
      const rate = quote.rates[index];
      if (
        !rate ||
        new Date(quote.expires_at).getTime() < Date.now() + 17 * 60000
      )
        fail(409, "Hitung ulang ongkir sebelum checkout.");
      if (quote.store_status !== "approved")
        fail(409, "Salah satu toko tidak aktif.");
      const total = quote.items.reduce(
        (sum, item) => sum + item.price * item.quantity,
        rate.cost,
      );
      return { ...quote, rate, index, total };
    });
    if (groups.reduce((sum, group) => sum + group.total, 0) > 100000000)
      fail(400, "Nilai pesanan di luar batas pembayaran.");
    const id = randomUUID();
    const stock = groups.flatMap((group) =>
      group.items.map((item) => ({ ...item, seller: group.seller })),
    );
    await reserveStock(client, stock);
    const voucher = await calculateVoucher(client, code, user.id, groups, true);
    const affiliates = await affiliatesFor(
      client,
      req,
      user.id,
      stock.map(({ id }) => id),
    );
    for (const group of groups) {
      group.discount = voucher.discounts.get(group.id) || 0;
      group.total -= group.discount;
      group.financials = saleFinancials(group, voucher, affiliates);
    }
    const total = groups.reduce((sum, group) => sum + group.total, 0);
    if (!Number.isSafeInteger(total) || total < 1 || total > 100000000)
      fail(400, "Nilai pesanan di luar batas pembayaran.");
    await client.query(
      "INSERT INTO lapakserbada.payments(id,customer,total,method,voucher_id,status) VALUES($1,$2,$3,$4,$5,$6)",
      [
        id,
        user.id,
        total,
        method.id,
        voucher.id,
        walletPayment ? "paid" : "pending",
      ],
    );
    for (const group of groups) {
      await client.query(
        `INSERT INTO lapakserbada.orders(id,customer,shop,items,total,expires_at,rate_index,payment_id,shipping_cost,discount,financials,status)
        VALUES($1,$2,$3,$4,$5,now()+interval '15 minutes',$6,$7,$8,$9,$10,$11)`,
        [
          group.id,
          user.id,
          group.shop,
          JSON.stringify(group.items),
          group.total,
          group.index,
          id,
          group.rate.cost,
          group.discount,
          group.financials,
          walletPayment ? "paid" : "pending",
        ],
      );
    }
    if (walletPayment) {
      await fundPaidOrders(
        client,
        groups,
        userWallet(user.id),
        "wallet_order_payment",
      );
      await closeStock(client, stock, true);
    }
    await notify(
      client,
      user.id,
      "payment-created:" + id,
      walletPayment
        ? "Pembayaran dengan Wallet berhasil."
        : "Pesanan dibuat. Selesaikan pembayaran dari menu Pesanan saya sebelum batas waktu.",
    );
    const {
      rows: [deadline],
    } = await client.query(
      "SELECT min(expires_at) AS expires_at FROM lapakserbada.orders WHERE payment_id=$1",
      [id],
    );
    return {
      id,
      total,
      groups,
      expiresAt: deadline.expires_at,
      status: walletPayment ? "paid" : "pending",
    };
  });

  if (walletPayment) {
    await queueShipments(order.id);
    return res
      .status(order.groups ? 201 : 200)
      .json({ id: order.id, status: "paid" });
  }
  if (!order.groups) {
    if (!order.url) return res.status(202).json({ id: order.id, url: null });
    return res.json({ id: order.id, url: order.url });
  }
  const items = order.groups
    .flatMap((group, index) => [
      ...group.items.map((item) => ({
        id: String(item.variantId || item.id),
        name: item.name.slice(0, 50),
        price: item.price,
        quantity: item.quantity,
      })),
      {
        id: "shipping-" + index,
        name: "Ongkos kirim",
        price: group.rate.cost,
        quantity: 1,
      },
      {
        id: "discount-" + index,
        name: "Diskon voucher",
        price: -group.discount,
        quantity: 1,
      },
    ])
    .filter((item) => item.price !== 0);
  const paymentStart = new Date(
    new Date(order.expiresAt).getTime() - 15 * 60000 + 7 * 3600000,
  );
  const payment = await snapPayment({
    transaction_details: { order_id: order.id, gross_amount: order.total },
    enabled_payments: [method.id],
    ...(method.id === "credit_card" ? { credit_card: { secure: true } } : {}),
    item_details: items,
    callbacks: { finish: process.env.PUBLIC_ORIGIN + "/payment/finish" },
    page_expiry: { duration: 15, unit: "minute" },
    expiry: {
      start_time:
        paymentStart.toISOString().slice(0, 19).replace("T", " ") + " +0700",
      duration: 15,
      unit: "minute",
    },
  });
  if (payment.rejected) {
    await finalize(order.id, "failed");
    fail(502, "Pembayaran belum dapat dibuat. Periksa pesanan.");
  }
  if (!payment.url) return res.status(202).json({ id: order.id, url: null });
  const savedPayment = await query(
    "UPDATE lapakserbada.payments SET payment_url=$2,snap_token=$3 WHERE id=$1 AND status='pending'",
    [order.id, payment.url, payment.token],
  );
  if (!savedPayment.rowCount) {
    void fetch(
      midtransApp +
        "/snap/v1/transactions/" +
        encodeURIComponent(payment.token) +
        "/cancel",
      {
        method: "POST",
        headers: {
          Authorization: midtransAuth,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(7000),
      },
    ).catch(() => {});
    fail(409, "Pembayaran sudah dibatalkan atau kedaluwarsa.");
  }
  res.status(201).json({ id: order.id, url: payment.url });
});

checkout.get("/orders", async (req, res) => {
  const user = await needUser(req);
  const { rows } = await query(
    `SELECT o.id,o.shop,o.total,o.status,o.items,o.created_at,o.expires_at,o.payment_id,o.shipping_cost,o.discount,
    ARRAY(SELECT r.product_id FROM lapakserbada.buyer_reviews r WHERE r.order_id=o.id) AS reviewed,
    COALESCE(p.payment_url,o.payment_url) AS payment_url,p.total AS payment_total,p.method,o.shipment_id,o.shipment_status,o.awb,
    q.rates->o.rate_index->>'courier' AS courier,q.rates->o.rate_index->>'service' AS courier_service,
    o.complaint,o.complaint_category,o.complaint_photos,o.refund_status,o.refund_amount,o.refund_reference,o.refund_at,
    o.delivered_at,o.completed_at,o.completion_source,o.shipment_history,
    CASE WHEN o.financials IS NOT NULL THEN o.delivered_at+interval '72 hours' END AS completion_due_at
    FROM lapakserbada.orders o LEFT JOIN lapakserbada.payments p ON p.id=o.payment_id
    LEFT JOIN lapakserbada.quotes q ON q.id=o.id
    WHERE o.customer=$1 ORDER BY o.created_at DESC LIMIT 50`,
    [user.id],
  );
  res.json({ orders: rows });
});

checkout.post("/orders/:id/received", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Pesanan tidak ditemukan.");
  res.json({ completed_at: await completeOrder(req.params.id, user.id) });
});

checkout.post("/orders/:id/reviews", async (req, res) => {
  const user = await needUser(req);
  const { productId, score } = req.body || {};
  const message = clean(req.body?.message, 600);
  if (
    !uuid.test(req.params.id) ||
    !Number.isInteger(productId) ||
    productId < 1 ||
    productId > 2147483647 ||
    !Number.isInteger(score) ||
    score < 1 ||
    score > 5 ||
    message.length < 3
  )
    fail(400, "Isi rating dan ulasan produk.");
  await transaction(async (client) => {
    const {
      rows: [order],
    } = await client.query(
      `SELECT items FROM lapakserbada.orders
      WHERE id=$1 AND customer=$2 AND status='paid' AND shipment_status='delivered'`,
      [req.params.id, user.id],
    );
    if (!order?.items.some((item) => item.id === productId))
      fail(409, "Ulasan hanya tersedia setelah paket diterima.");
    const { rowCount: found } = await client.query(
      "SELECT id FROM lapakserbada.products WHERE id=$1 FOR UPDATE",
      [productId],
    );
    if (!found) fail(404, "Produk tidak ditemukan.");
    const result = await client.query(
      `INSERT INTO lapakserbada.buyer_reviews(order_id,product_id,score,message)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [req.params.id, productId, score, message],
    );
    if (!result.rowCount) fail(409, "Produk ini sudah kamu ulas.");
    await client.query(
      `UPDATE lapakserbada.products SET rating=(
      SELECT round(avg(score),1)::text FROM lapakserbada.buyer_reviews WHERE product_id=$1) WHERE id=$1`,
      [productId],
    );
  });
  res.status(201).json({ ok: true });
});

checkout.put(
  "/orders/:id/review-photo",
  async (req, res, next) => {
    const user = await needUser(req);
    const productId = Number(req.query.productId);
    if (
      !uuid.test(req.params.id) ||
      !Number.isInteger(productId) ||
      productId < 1 ||
      productId > 2147483647
    )
      fail(400, "Produk atau pesanan tidak valid.");
    await limit("review-photo:" + user.id, 20, 15);
    const {
      rows: [order],
    } = await query(
      `SELECT items FROM lapakserbada.orders
       WHERE id=$1 AND customer=$2 AND status='paid' AND shipment_status='delivered'`,
      [req.params.id, user.id],
    );
    if (!order?.items?.some((item) => item.id === productId))
      fail(409, "Foto ulasan hanya tersedia setelah paket diterima.");
    const {
      rows: [{ count }],
    } = await query(
      "SELECT count(*)::int AS count FROM lapakserbada.review_photos WHERE order_id=$1 AND product_id=$2",
      [req.params.id, productId],
    );
    if (count >= 4) fail(409, "Maksimal 4 foto per ulasan.");
    res.locals.user = user;
    res.locals.productId = productId;
    next();
  },
  raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "8mb",
    inflate: false,
  }),
  async (req, res) => {
    const user = res.locals.user;
    const productId = res.locals.productId;
    if (!validPhoto(req.headers["content-type"], req.body))
      fail(400, "Pilih foto JPG, PNG, atau WebP yang valid.");
    const processed = await productImageSize(req.body, 1200).catch(() =>
      fail(400, "Foto tidak bisa diproses atau terlalu besar."),
    );
    const photoId = randomUUID();
    const key = storageConfigured
      ? `reviews/${req.params.id}/${photoId}.webp`
      : null;
    if (key) {
      await savePhoto(key, processed, "image/webp").catch(() =>
        fail(503, "Foto belum dapat disimpan. Coba lagi."),
      );
    }
    await query(
      `INSERT INTO lapakserbada.review_photos(id,order_id,product_id,owner,mime,object_key,content)
       VALUES($1,$2,$3,$4,'image/webp',$5,$6)`,
      [photoId, req.params.id, productId, user.id, key, key ? null : processed],
    );
    res.status(201).json({ id: photoId });
  },
);

checkout.delete("/orders/:id/review-photo/:photoId", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id) || !uuid.test(req.params.photoId))
    fail(404, "Foto tidak ditemukan.");
  await query(
    "DELETE FROM lapakserbada.review_photos WHERE id=$1 AND order_id=$2 AND owner=$3",
    [req.params.photoId, req.params.id, user.id],
  );
  res.json({ ok: true });
});

const complaintCategories = new Set([
  "Barang rusak / cacat",
  "Barang tidak sesuai pesanan",
  "Barang kurang / tidak lengkap",
  "Paket belum diterima",
  "Lainnya",
]);

checkout.put(
  "/orders/:id/complaint-photo",
  async (req, res, next) => {
    const user = await needUser(req);
    if (!uuid.test(req.params.id)) fail(404, "Pesanan tidak ditemukan.");
    await limit("complaint-photo:" + user.id, 16, 15);
    const { rows: [order] } = await query(
      `SELECT id FROM lapakserbada.orders
      WHERE id=$1 AND customer=$2 AND status='paid' AND completed_at IS NULL AND complaint IS NULL`,
      [req.params.id, user.id],
    );
    if (!order) fail(409, "Pesanan tidak dapat menerima foto bukti.");
    const { rows: [{ count }] } = await query(
      "SELECT count(*)::int AS count FROM lapakserbada.complaint_evidence WHERE order_id=$1",
      [req.params.id],
    );
    if (count >= 4) fail(409, "Maksimal 4 foto bukti komplain.");
    res.locals.user = user;
    next();
  },
  raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "8mb",
    inflate: false,
  }),
  async (req, res) => {
    const user = res.locals.user;
    if (!validPhoto(req.headers["content-type"], req.body))
      fail(400, "Pilih foto JPG, PNG, atau WebP yang valid.");
    const processed = await productImageSize(req.body, 1200).catch(() =>
      fail(400, "Foto tidak bisa diproses atau terlalu besar."),
    );
    const photoId = randomUUID();
    const key = storageConfigured
      ? `complaints/${req.params.id}/${photoId}.webp`
      : null;
    if (key) {
      await savePhoto(key, processed, "image/webp").catch(() =>
        fail(503, "Foto belum dapat disimpan. Coba lagi."),
      );
    }
    await query(
      `INSERT INTO lapakserbada.complaint_evidence(id,order_id,owner,mime,object_key,content)
      VALUES($1,$2,$3,'image/webp',$4,$5)`,
      [photoId, req.params.id, user.id, key, key ? null : processed],
    );
    res.status(201).json({ id: photoId });
  },
);

checkout.get("/orders/:id/complaint-photo/:photoId", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id) || !uuid.test(req.params.photoId))
    fail(404, "Foto tidak ditemukan.");
  const {
    rows: [photo],
  } = await query(
    `SELECT e.mime, e.object_key, e.content, o.customer
    FROM lapakserbada.complaint_evidence e
    JOIN lapakserbada.orders o ON o.id=e.order_id
    WHERE e.id=$1 AND e.order_id=$2`,
    [req.params.photoId, req.params.id],
  );
  if (!photo || (user.role !== "admin" && photo.customer !== user.id))
    fail(404, "Foto tidak ditemukan.");
  const content =
    photo.content ||
    (await readPhoto(photo.object_key).catch(() =>
      fail(503, "Foto belum dapat dimuat."),
    ));
  res
    .set("Cache-Control", "private, max-age=3600")
    .set("X-Content-Type-Options", "nosniff")
    .set("Content-Security-Policy", "sandbox; default-src 'none'")
    .type(photo.mime)
    .send(content);
});

checkout.post("/orders/:id/complaint", async (req, res) => {
  const user = await needUser(req);
  const message = clean(req.body?.message, 600);
  const category = complaintCategories.has(req.body?.category)
    ? req.body.category
    : null;
  const rawPhotos = Array.isArray(req.body?.photoIds) ? req.body.photoIds : [];
  const photoIds = [
    ...new Set(rawPhotos.filter((id) => typeof id === "string" && uuid.test(id))),
  ].slice(0, 4);
  if (!uuid.test(req.params.id) || message.length < 10)
    fail(400, "Tulis alasan komplain minimal 10 karakter.");
  let verifiedPhotos = [];
  if (photoIds.length) {
    const { rows } = await query(
      `SELECT id FROM lapakserbada.complaint_evidence
      WHERE order_id=$1 AND owner=$2 AND id=ANY($3::uuid[])`,
      [req.params.id, user.id, photoIds],
    );
    verifiedPhotos = rows.map(({ id }) => id);
  }
  const result = await query(
    `UPDATE lapakserbada.orders SET complaint=$3,complaint_category=$4,complaint_photos=$5::jsonb,refund_status='review'
    WHERE id=$1 AND customer=$2 AND status='paid' AND completed_at IS NULL AND complaint IS NULL
    AND (financials IS NULL OR delivered_at IS NULL OR delivered_at+interval '72 hours'>now())`,
    [req.params.id, user.id, message, category, JSON.stringify(verifiedPhotos)],
  );
  if (!result.rowCount)
    fail(409, "Pesanan tidak dapat diajukan untuk peninjauan.");
  res.json({ status: "review", photoIds: verifiedPhotos });
});

checkout.get("/refunds", async (req, res) => {
  await needUser(req, "admin");
  const { rows } =
    await query(`SELECT o.id,o.payment_id,o.shop,(o.total-COALESCE(o.refund_amount,0))::bigint AS total,
    COALESCE(o.refund_amount,0)::bigint AS refunded_amount,o.items,o.shipping_cost,o.discount,
    o.status,o.shipment_status,o.awb,o.created_at,
    o.complaint,o.complaint_category,o.complaint_photos,
    o.refund_status,p.method,u.name AS customer_name,u.email AS customer_email,
    (o.status <> 'paid' OR o.shipment_status IN ('failed','cancelled','returned','expired')) AS must_full_refund
    FROM lapakserbada.orders o
    LEFT JOIN lapakserbada.payments p ON p.id=o.payment_id
    LEFT JOIN lapakserbada.users u ON u.id=o.customer
    WHERE o.refund_status='review' ORDER BY o.created_at LIMIT 50`);
  res.json({ refunds: rows });
});

checkout.post("/refunds/:id", async (req, res) => {
  const admin = await needUser(req, "admin");
  const { status, amount } = req.body || {};
  const reference = clean(req.body?.reference, 160);
  if (
    !uuid.test(req.params.id) ||
    !["confirmed", "rejected"].includes(status) ||
    !reference ||
    (status === "confirmed" && (!Number.isSafeInteger(amount) || amount < 1))
  )
    fail(400, "Masukkan nominal dan referensi atau alasan keputusan.");
  await transaction(async (client) => {
    const {
      rows: [existing],
    } = await client.query(
      `SELECT o.id,o.customer,o.shop,o.total,o.status,o.shipment_status,o.refund_status,
      COALESCE(o.refund_amount,0) AS refund_amount,o.completed_at,o.financials,
      (SELECT method FROM lapakserbada.payments p WHERE p.id=o.payment_id) AS method
      FROM lapakserbada.orders o WHERE o.id=$1 FOR UPDATE`,
      [req.params.id],
    );
    if (!existing || existing.refund_status !== "review" || existing.completed_at)
      fail(409, "Periksa status pengajuan dan nominal pengembalian.");
    const previousRefund = Number(existing.refund_amount || 0);
    const remaining = Number(existing.total) - previousRefund;
    const failedShipment = ["failed", "cancelled", "returned", "expired"].includes(
      existing.shipment_status,
    );
    const lateCancelledOrder = existing.status !== "paid";
    const addedAmount = status === "confirmed" ? amount : 0;
    if (
      status === "confirmed" &&
      (addedAmount > remaining ||
        ((failedShipment || lateCancelledOrder) && addedAmount !== remaining))
    )
      fail(409, "Periksa status pengajuan dan nominal pengembalian.");
    const totalRefund = previousRefund + addedAmount;
    const nextStatus =
      status === "rejected" && previousRefund > 0 ? "confirmed" : status;
    await client.query(
      `UPDATE lapakserbada.orders SET refund_status=$2,refund_amount=$3,
      refund_reference=$4,refund_by=$5,refund_at=now() WHERE id=$1`,
      [req.params.id, nextStatus, totalRefund, reference, admin.id],
    );
    if (addedAmount > 0) {
      await refundEscrow(
        client,
        existing,
        addedAmount,
        previousRefund > 0 ? "supplemental:" + totalRefund : "",
      );
    }
    await notify(
      client,
      existing.customer,
      "refund:" +
        req.params.id +
        (previousRefund > 0 ? ":" + totalRefund : ""),
      status === "confirmed"
        ? "Pengembalian dana dari " + existing.shop + " terkonfirmasi."
        : "Permintaan pengembalian dana dari " + existing.shop + " ditolak.",
    );
  });
  res.json({ status });
});

checkout.get("/seller-orders", async (req, res) => {
  const user = await needUser(req);
  const { rows } = await query(
    `SELECT o.id,o.shop,o.total,o.shipping_cost,o.discount,o.items,o.status,o.created_at,
    o.shipment_status,o.awb,o.shipment_id,o.refund_status,o.refund_amount,o.complaint,o.complaint_category,
    o.delivered_at,o.completed_at,o.shipment_history,(o.financials->>'sellerNet')::bigint AS seller_net,
    q.receiver,q.rates->o.rate_index->>'courier' AS courier,q.rates->o.rate_index->>'service' AS courier_service
    FROM lapakserbada.orders o JOIN lapakserbada.quotes q ON q.id=o.id
    JOIN lapakserbada.users s ON s.id=q.seller
    WHERE (q.seller=$1 OR ($2 AND s.password='disabled')) AND o.status='paid' ORDER BY o.created_at DESC LIMIT 50`,
    [user.id, user.role === "admin"],
  );
  res.json({ orders: rows });
});

checkout.post("/seller-orders/:id/problem", async (req, res) => {
  const user = await needUser(req);
  const message = clean(req.body?.message, 600);
  if (!uuid.test(req.params.id) || message.length < 10)
    fail(400, "Jelaskan kendala pengiriman minimal 10 karakter.");
  await transaction(async (client) => {
    const {
      rows: [order],
    } = await client.query(
      `UPDATE lapakserbada.orders o SET complaint=$4,refund_status='review'
      FROM lapakserbada.quotes q JOIN lapakserbada.users s ON s.id=q.seller
      WHERE o.id=$1 AND q.id=o.id AND (q.seller=$2 OR ($3 AND s.password='disabled'))
      AND o.status='paid' AND o.refund_status IS NULL AND o.shipment_status IS DISTINCT FROM 'delivered'
      RETURNING o.customer,o.shop`,
      [req.params.id, user.id, user.role === "admin", message],
    );
    if (!order) fail(409, "Pesanan tidak tersedia untuk peninjauan.");
    await notify(
      client,
      order.customer,
      "seller-problem:" + req.params.id,
      "Toko " +
        order.shop +
        " melaporkan kendala pengiriman. Tim Lapak Serba Ada akan meninjau pesanan.",
    );
  });
  res.json({ status: "review" });
});

function parcelItems(items) {
  return items.map((item) => ({
    name: [item.name, item.variant].filter(Boolean).join(" / ").slice(0, 150),
    sku: String(item.variantId || item.id),
    qty: item.quantity,
    weightKg: item.weight / 1000,
    value: item.price,
  }));
}

async function saveShipment(id, shipment, eventId = null) {
  if (
    !/^OH[A-Z0-9]{12}$/i.test(shipment?.id || "") ||
    ![
      "submitting",
      "booked",
      "awb_ready",
      "picked_up",
      "in_transit",
      "out_for_delivery",
      "delivered",
      "failed",
      "unknown",
      "problem",
      "returned",
      "cancel_requested",
      "cancelled",
      "expired",
    ].includes(shipment.status) ||
    shipment.livemode !== false
  )
    fail(502, "Status pengiriman belum dikonfirmasi.");
  const updated = Date.parse(shipment.updatedAt);
  const when = Number.isFinite(updated) ? new Date(updated) : new Date();
  const delivered = Date.parse(shipment.deliveredAt);
  const deliveredAt = Number.isFinite(delivered) ? new Date(delivered) : when;
  const history = (
    Array.isArray(shipment.tracking?.events) ? shipment.tracking.events : []
  )
    .slice(0, 50)
    .map((event) => ({
      at: Number.isFinite(Date.parse(event.at)) ? event.at : null,
      description: clean(event.description, 300),
    }))
    .filter(({ description }) => description);
  await transaction(async (client) => {
    if (eventId) {
      const inserted = await client.query(
        "INSERT INTO lapakserbada.shipment_events(id,order_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [eventId, id],
      );
      if (!inserted.rowCount) return;
    }
    const {
      rows: [current],
    } = await client.query(
      `UPDATE lapakserbada.orders SET shipment_id=$2,shipment_status=$3,awb=COALESCE($4,awb),
      shipment_updated_at=$5,
      delivered_at=CASE WHEN $3='delivered' THEN COALESCE(delivered_at,LEAST($7::timestamptz,now())) ELSE delivered_at END,
      shipment_history=CASE WHEN jsonb_array_length($6::jsonb)>0 THEN $6::jsonb ELSE shipment_history END
      WHERE id=$1 AND status='paid' AND (shipment_id IS NULL OR shipment_id=$2)
      AND (shipment_status IS DISTINCT FROM 'delivered' OR $3='delivered')
      AND (shipment_updated_at IS NULL OR $5>=shipment_updated_at) RETURNING customer,shop`,
      [
        id,
        shipment.id,
        shipment.status,
        shipment.awb || null,
        when,
        JSON.stringify(history),
        deliveredAt,
      ],
    );
    if (!current) return;
    if (shipment.awb)
      await notify(
        client,
        current.customer,
        "awb:" + id + ":" + shipment.awb,
        "Nomor resi dari " + current.shop + " tersedia: " + shipment.awb + ".",
      );
    if (shipment.status === "delivered")
      await notify(
        client,
        current.customer,
        "delivered:" + id,
        "Paket dari " + current.shop + " sudah diterima.",
      );
    const stage = {
      booked: ["booked", "Pengiriman dibuat"],
      awb_ready: ["awb_ready", "Resi sudah terbit"],
      confirmed: ["booked", "Pengiriman dikonfirmasi"],
      picked_up: ["picked_up", "Paket dijemput"],
      collected: ["picked_up", "Paket dijemput"],
      in_transit: ["in_transit", "Paket dalam perjalanan"],
      out_for_delivery: ["out_for_delivery", "Paket sedang diantar"],
      cancelled: ["cancelled", "Pengiriman dibatalkan"],
      returned: ["returned", "Paket dikembalikan"],
    }[shipment.status];
    if (Array.isArray(stage))
      await notify(
        client,
        current.customer,
        `shipment:${id}:${stage[0]}`,
        `${stage[1]} · ${current.shop}.`,
      );
    if (
      ["failed", "returned", "cancelled", "expired"].includes(shipment.status)
    ) {
      const review = await client.query(
        `UPDATE lapakserbada.orders SET
          complaint=CASE WHEN complaint IS NULL OR refund_status='rejected' THEN 'Pengiriman berhenti dan perlu ditinjau.'
            ELSE left(complaint || ' | Pengiriman berhenti dan sisa dana perlu ditinjau.', 600) END,
          refund_status='review'
        WHERE id=$1 AND completed_at IS NULL AND (
          refund_status IS NULL OR refund_status='rejected'
          OR (refund_status='confirmed' AND COALESCE(refund_amount,0) < total)
        )`,
        [id],
      );
      if (review.rowCount)
        await notify(
          client,
          current.customer,
          "shipment-failed:" + id,
          "Pengiriman dari " + current.shop + " gagal dan sedang ditinjau.",
        );
    }
  });
}

async function processShipment(id) {
  if (!shippingKey?.startsWith("ohk_test_"))
    fail(503, "Layanan pengiriman belum tersedia.");
  const {
    rows: [order],
  } = await query(
    `SELECT o.id,o.shipment_id,o.rate_index,o.refund_status,q.provider_id,q.sender,q.receiver,q.items,q.rates,q.expires_at
    FROM lapakserbada.orders o JOIN lapakserbada.quotes q ON q.id=o.id
    WHERE o.id=$1 AND o.status='paid'`,
    [id],
  );
  if (!order) fail(404, "Pesanan tidak ditemukan.");
  const booking = !order.shipment_id;
  if (booking && ["review", "confirmed"].includes(order.refund_status))
    fail(409, "Pesanan sedang ditinjau untuk pengembalian dana.");
  const original = order.rates[order.rate_index];
  if (!original) fail(409, "Pilihan kurir pesanan tidak tersedia.");
  let quoteId = order.provider_id;
  let rateCode = original.code;
  if (booking && new Date(order.expires_at).getTime() <= Date.now()) {
    const authorization = { Authorization: "Bearer " + shippingKey };
    const previous = await fetch(
      "https://api.ongkirhub.com/v1/shipments?" +
        new URLSearchParams({ externalRef: order.id }),
      {
        headers: authorization,
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!previous.ok) fail(502, "Riwayat pengiriman belum dapat diperiksa.");
    const { data } = await previous.json().catch(() => ({}));
    if (data?.[0]) {
      await saveShipment(id, data[0]);
      return { status: data[0].status, awb: data[0].awb || null };
    }
    const refreshed = await fetch("https://api.ongkirhub.com/v1/rates", {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({
        sender: order.sender,
        receiver: order.receiver,
        pickupType: "DROP",
        items: parcelItems(order.items),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!refreshed.ok) fail(502, "Tarif pengiriman belum dapat diperbarui.");
    const quote = await refreshed.json().catch(() => ({}));
    const replacement = quote.rates?.find(
      (rate) =>
        (original.courierCode
          ? rate.courierCode === original.courierCode
          : rate.courierName === original.courier) &&
        rate.serviceName === original.service,
    );
    if (
      quote.livemode !== false ||
      !quote.id ||
      !Number.isFinite(Date.parse(quote.expiresAt)) ||
      !replacement ||
      replacement.price?.total !== original.cost
    ) {
      fail(
        409,
        "Layanan atau tarif pengiriman berubah. Laporkan kendala untuk ditinjau admin.",
      );
    }
    await query(
      `UPDATE lapakserbada.quotes SET provider_id=$3,expires_at=$4,rates=jsonb_set(rates,ARRAY[$5::text,'code'],to_jsonb($6::text))
      WHERE id=$1 AND provider_id=$2`,
      [
        order.id,
        order.provider_id,
        quote.id,
        quote.expiresAt,
        order.rate_index,
        replacement.rateCode,
      ],
    );
    const {
      rows: [latest],
    } = await query(
      "SELECT provider_id,rates FROM lapakserbada.quotes WHERE id=$1",
      [order.id],
    );
    quoteId = latest.provider_id;
    rateCode = latest.rates[order.rate_index].code;
  }
  const path = booking
    ? "/shipments"
    : "/shipments/" + encodeURIComponent(order.shipment_id);
  const headers = {
    Authorization: "Bearer " + shippingKey,
    "Content-Type": "application/json",
  };
  if (booking)
    headers["Idempotency-Key"] = createHash("sha256")
      .update("shipment:" + order.id + ":" + quoteId)
      .digest("hex");
  const body = booking
    ? JSON.stringify({
        sender: order.sender,
        receiver: order.receiver,
        quoteId,
        rateCode,
        externalRef: order.id,
        pickupType: "DROP",
        items: parcelItems(order.items),
      })
    : undefined;
  const response = await fetch("https://api.ongkirhub.com/v1" + path, {
    method: booking ? "POST" : "GET",
    headers,
    body,
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const code = (await response.json().catch(() => null))?.error?.code;
    if (code === "wallet_insufficient_funds")
      fail(409, "Saldo pengiriman belum mencukupi. Hubungi admin.");
    if (code === "idempotency_conflict" || code === "order_reconciling")
      fail(409, "Pesanan sedang diproses. Coba perbarui sebentar lagi.");
    if (code === "quote_expired" && booking) {
      await query(
        "UPDATE lapakserbada.quotes SET expires_at=now() WHERE id=$1 AND provider_id=$2",
        [order.id, quoteId],
      );
      fail(409, "Penawaran pengiriman berubah. Coba buat resi lagi.");
    }
    if (code) console.error("Pengiriman OngkirHub:", code);
    fail(
      502,
      "Pengiriman belum dapat diproses. Hubungi admin jika kendala berlanjut.",
    );
  }
  const result = await response.json().catch(() => ({}));
  const shipment = result.data || result;
  await saveShipment(id, shipment);
  return { status: shipment.status, awb: shipment.awb || null };
}

checkout.post("/shipments/:id", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Pesanan tidak ditemukan.");
  if (!shippingKey?.startsWith("ohk_test_"))
    fail(503, "Layanan pengiriman belum tersedia.");
  await limit("shipment:" + user.id, 20, 15);
  const {
    rows: [owned],
  } = await query(
    `SELECT o.id FROM lapakserbada.orders o
    JOIN lapakserbada.quotes q ON q.id=o.id JOIN lapakserbada.users s ON s.id=q.seller
    WHERE o.id=$1 AND (q.seller=$2 OR ($3 AND s.password='disabled')) AND o.status='paid'`,
    [req.params.id, user.id, user.role === "admin"],
  );
  if (!owned) fail(404, "Pesanan tidak ditemukan.");
  res.json(await processShipment(req.params.id));
});

checkout.post("/webhook/ongkirhub", async (req, res) => {
  checkWebhook(
    req,
    "OngkirHub-Signature",
    process.env.ONGKIRHUB_WEBHOOK_SECRET,
  );
  const event = req.body;
  if (
    !event ||
    typeof event.id !== "string" ||
    !/^[\w-]{1,128}$/.test(event.id)
  )
    fail(400, "Notifikasi pengiriman tidak valid.");
  const shipment = event.data?.shipment;
  if (
    event.livemode === false &&
    typeof event.type === "string" &&
    event.type.startsWith("shipment.") &&
    shipment
  ) {
    const ref = uuid.test(shipment.externalRef) ? shipment.externalRef : null;
    const {
      rows: [order],
    } = await query(
      `SELECT id FROM lapakserbada.orders WHERE status='paid' AND
        (shipment_id=$1 OR (id=$2 AND shipment_id IS NULL)) ORDER BY (shipment_id=$1) DESC NULLS LAST LIMIT 1`,
      [shipment.id, ref],
    );
    if (order) await saveShipment(order.id, shipment, event.id);
  }
  res.json({ ok: true });
});

async function finalize(id, status) {
  await transaction(async (client) => {
    await client.query(
      "UPDATE lapakserbada.payments SET status=$2 WHERE id=$1 AND status='pending'",
      [id, status],
    );
    const { rows: orders } = await client.query(
      `UPDATE lapakserbada.orders SET status=$2
      WHERE (payment_id=$1 OR (payment_id IS NULL AND id=$1)) AND status='pending'
      RETURNING id,customer,shop,items,total,financials`,
      [id, status],
    );
    await closeStock(
      client,
      orders.flatMap(({ items }) => items),
      status === "paid",
    );
    if (status === "paid")
      await fundPaidOrders(
        client,
        orders,
        "midtrans",
        "midtrans_order_payment",
      );
    for (const order of orders) {
      const ending = {
        paid: "terkonfirmasi",
        expired: "kedaluwarsa",
        cancelled: "dibatalkan",
        failed: "gagal",
      }[status];
      await notify(
        client,
        order.customer,
        "order:" + order.id + ":" + status,
        "Pembayaran untuk " + order.shop + " " + ending + ".",
      );
    }
  });
  if (status === "paid") await queueShipments(id);
}

async function queueShipments(id) {
  if (!shippingKey?.startsWith("ohk_test_")) return;
  const { rows } = await query(
    `UPDATE lapakserbada.orders SET shipment_checked_at=now()
    WHERE status='paid' AND shipment_id IS NULL AND shipment_checked_at IS NULL
      AND (payment_id=$1 OR (payment_id IS NULL AND id=$1)) RETURNING id`,
    [id],
  );
  void Promise.allSettled(
    rows.map(({ id: orderId }) => processShipment(orderId)),
  ).then((results) => {
    for (const result of results)
      if (result.status === "rejected")
        console.error(
          "Booking pengiriman otomatis:",
          result.reason?.code || result.reason?.name || "failed",
        );
  });
}

const closedPayments = ["paid", "expired", "cancelled"];
async function reconcile(order) {
  const status = await paymentStatus(order);
  if (closedPayments.includes(status)) await finalize(order.id, status);
  return status;
}

async function cancelPayment(order) {
  const status = await reconcile(order);
  if (closedPayments.includes(status)) return status;
  if (status === "pending") {
    await fetch(midtransApi + "/v2/" + order.id + "/cancel", {
      method: "POST",
      headers: { Authorization: midtransAuth, Accept: "application/json" },
      signal: AbortSignal.timeout(7000),
    });
    return reconcile(order);
  }
  if (status !== "missing") return status;
  const token =
    order.snap_token ||
    /\/(?:redirection|redirect)\/([\w-]+)$/.exec(order.payment_url || "")?.[1];
  if (!token) {
    const createdAtMs = order.expires_at
      ? new Date(order.expires_at).getTime() - 15 * 60000
      : 0;
    if (!order.payment_url && status === "missing") {
      if (createdAtMs && Date.now() - createdAtMs < 15000) return "pending";
      await finalize(order.id, "cancelled");
      return "cancelled";
    }
    if (
      !order.payment_url &&
      Date.now() > new Date(order.expires_at).getTime() + 120000
    ) {
      await finalize(order.id, "expired");
      return "expired";
    }
    return "missing";
  }
  const response = await fetch(
    midtransApp +
      "/snap/v1/transactions/" +
      encodeURIComponent(token) +
      "/cancel",
    {
      method: "POST",
      headers: {
        Authorization: midtransAuth,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(7000),
    },
  );
  const result = await response.json().catch(() => ({}));
  if (
    (response.ok && result.canceled_at) ||
    result.error_messages?.includes("token already canceled")
  ) {
    const latest = await reconcile(order);
    if (latest === "missing") {
      await finalize(order.id, "cancelled");
      return "cancelled";
    }
    return latest;
  }
  if (
    Date.now() > new Date(order.expires_at).getTime() + 120000 &&
    result.error_messages?.includes("token not found")
  ) {
    const latest = await reconcile(order);
    if (latest === "missing") {
      await finalize(order.id, "expired");
      return "expired";
    }
    return latest;
  }
  return reconcile(order);
}

checkout.get("/payments/:id/status", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Pembayaran tidak ditemukan.");
  const {
    rows: [payment],
  } = await query(
    `SELECT p.id,p.total,p.status,p.method,p.payment_url,p.checked_at,
      (SELECT min(o.expires_at) FROM lapakserbada.orders o WHERE o.payment_id=p.id) AS expires_at
    FROM lapakserbada.payments p WHERE p.id=$1 AND p.customer=$2`,
    [req.params.id, user.id],
  );
  if (!payment) {
    const {
      rows: [single],
    } = await query(
      `SELECT id,total,status,payment_url,checked_at,expires_at
      FROM lapakserbada.orders WHERE id=$1 AND customer=$2 AND payment_id IS NULL`,
      [req.params.id, user.id],
    );
    if (!single) fail(404, "Pembayaran tidak ditemukan.");
    if (
      single.status === "pending" &&
      midtransReady &&
      (!single.checked_at ||
        Date.now() - new Date(single.checked_at).getTime() > 5000)
    ) {
      await query(
        "UPDATE lapakserbada.orders SET checked_at=now() WHERE id=$1",
        [single.id],
      );
      try {
        single.status = await reconcile(single);
      } catch {}
    }
    const { rows: orders } = await query(
      `SELECT o.id,o.shop,o.total,o.shipping_cost,o.discount,o.status,o.items,o.shipment_id,o.shipment_status,o.awb,
      q.rates->o.rate_index->>'courier' AS courier,q.rates->o.rate_index->>'service' AS courier_service
      FROM lapakserbada.orders o LEFT JOIN lapakserbada.quotes q ON q.id=o.id WHERE o.id=$1`,
      [single.id],
    );
    return res.json({
      id: single.id,
      status: single.status,
      total: single.total,
      method: null,
      expiresAt: single.expires_at,
      paymentUrl: single.payment_url,
      orders,
    });
  }
  if (
    payment.status === "pending" &&
    midtransReady &&
    (!payment.checked_at ||
      Date.now() - new Date(payment.checked_at).getTime() > 5000)
  ) {
    await query(
      "UPDATE lapakserbada.payments SET checked_at=now() WHERE id=$1",
      [payment.id],
    );
    try {
      payment.status = await reconcile(payment);
    } catch {}
  }
  const { rows: orders } = await query(
    `SELECT o.id,o.shop,o.total,o.shipping_cost,o.discount,o.status,o.items,o.shipment_id,o.shipment_status,o.awb,
    q.rates->o.rate_index->>'courier' AS courier,q.rates->o.rate_index->>'service' AS courier_service
    FROM lapakserbada.orders o LEFT JOIN lapakserbada.quotes q ON q.id=o.id
    WHERE o.payment_id=$1 ORDER BY o.created_at`,
    [payment.id],
  );
  res.json({
    id: payment.id,
    status: payment.status,
    total: payment.total,
    method: payment.method,
    expiresAt: payment.expires_at,
    paymentUrl: payment.payment_url,
    orders,
  });
});

checkout.post("/payments/:id/cancel", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id) || !midtransReady)
    fail(404, "Pembayaran tidak ditemukan.");
  await limit("cancel-payment:" + user.id, 8, 15);
  const {
    rows: [order],
  } = await query(
    `SELECT p.id,p.total,p.payment_url,p.snap_token,o.expires_at
    FROM lapakserbada.payments p JOIN lapakserbada.orders o ON o.payment_id=p.id
    WHERE p.id=$1 AND p.customer=$2 AND p.status='pending'
    UNION ALL SELECT id,total,payment_url,NULL AS snap_token,expires_at FROM lapakserbada.orders
    WHERE id=$1 AND customer=$2 AND payment_id IS NULL AND status='pending' LIMIT 1`,
    [req.params.id, user.id],
  );
  if (!order) fail(404, "Pembayaran belum dibayar tidak ditemukan.");
  const status = await cancelPayment(order);
  if (!closedPayments.includes(status))
    fail(
      409,
      "Pembatalan belum dapat dikonfirmasi. Periksa kembali status pesanan.",
    );
  res.json({ status });
});
checkout.post("/webhook/midtrans", async (req, res) => {
  const body = req.body || {};
  if (typeof body.order_id !== "string") fail(400, "Notifikasi tidak valid.");
  const topupId = topupIdFromPayment(body.order_id);
  const ppobId = ppobIdFromPayment(body.order_id);
  if (!topupId && !ppobId && !uuid.test(body.order_id))
    fail(400, "Notifikasi tidak valid.");
  verifyMidtransNotification(body);
  if (topupId) {
    const {
      rows: [topup],
    } = await query("SELECT * FROM lapakserbada.wallet_topups WHERE id=$1", [
      topupId,
    ]);
    if (topup) await reconcileTopup(topup, { allowLatePaid: true });
    return res.json({ ok: true });
  }
  if (ppobId) {
    const {
      rows: [ppobOrder],
    } = await query("SELECT * FROM lapakserbada.ppob_orders WHERE id=$1", [
      ppobId,
    ]);
    if (ppobOrder) await reconcilePpobPayment(ppobOrder, { allowLatePaid: true });
    return res.json({ ok: true });
  }
  const {
    rows: [order],
  } = await query(
    `SELECT id,total,status FROM lapakserbada.payments WHERE id=$1 AND method IS DISTINCT FROM 'wallet'
    UNION ALL SELECT id,total,status FROM lapakserbada.orders WHERE id=$1 AND payment_id IS NULL`,
    [body.order_id],
  );
  if (order) {
    if (order.status === "pending") {
      await reconcile(order);
    } else if (["cancelled", "expired", "failed"].includes(order.status)) {
      const actual = await paymentStatus(order);
      if (actual === "paid") {
        console.error("Midtrans late settlement:", order.id);
        await transaction(async (client) => {
          const { rows: lateOrders } = await client.query(
            `UPDATE lapakserbada.orders SET
              complaint=COALESCE(complaint, 'Pembayaran diterima setelah pesanan dibatalkan/kedaluwarsa dan perlu pengembalian dana.'),
              refund_status='review'
            WHERE (payment_id=$1 OR (payment_id IS NULL AND id=$1))
              AND status IN ('cancelled','expired','failed')
              AND refund_status IS NULL
            RETURNING id,customer,shop,total,financials`,
            [order.id],
          );
          if (!lateOrders.length) return;
          await fundPaidOrders(
            client,
            lateOrders,
            "midtrans",
            "midtrans_late_payment",
          );
          const { rows: admins } = await client.query(
            "SELECT id FROM lapakserbada.users WHERE role='admin'",
          );
          for (const item of lateOrders) {
            await notify(
              client,
              item.customer,
              "late-payment:" + item.id,
              "Pembayaran untuk " +
                item.shop +
                " masuk setelah pesanan berakhir dan otomatis diajukan untuk pengembalian dana.",
            );
            for (const admin of admins) {
              await notify(
                client,
                admin.id,
                "admin-late-payment:" + item.id,
                "Pembayaran terlambat terdeteksi pada pesanan " +
                  item.shop +
                  ". Periksa antrean refund.",
              );
            }
          }
        });
      }
    }
  }
  res.json({ ok: true });
});

export function startReconciliation() {
  if (!midtransReady) return;
  let working = false;
  setInterval(async () => {
    if (working) return;
    working = true;
    try {
      const due = await Promise.all([
        query(`UPDATE lapakserbada.orders SET checked_at=now() WHERE id IN (
          SELECT id FROM lapakserbada.orders WHERE payment_id IS NULL AND status='pending' AND
          (checked_at IS NULL OR checked_at < now()-interval '2 minutes') ORDER BY checked_at NULLS FIRST LIMIT 10) RETURNING id,total,payment_url,expires_at`),
        query(`UPDATE lapakserbada.payments SET checked_at=now() WHERE id IN (
          SELECT id FROM lapakserbada.payments WHERE status='pending' AND
          (checked_at IS NULL OR checked_at < now()-interval '2 minutes') ORDER BY checked_at NULLS FIRST LIMIT 10)
          RETURNING id,total,payment_url,snap_token,(SELECT min(o.expires_at) FROM lapakserbada.orders o WHERE o.payment_id=payments.id) AS expires_at`),
      ]);
      await Promise.allSettled(
        due
          .flatMap(({ rows }) => rows)
          .map((order) =>
            order.expires_at &&
            new Date(order.expires_at).getTime() < Date.now()
              ? cancelPayment(order)
              : reconcile(order),
          ),
      );
    } catch (error) {
      console.error("Rekonsiliasi Midtrans:", error.code || error.name);
    } finally {
      working = false;
    }
  }, 60000).unref();
}

export function startShipmentTracking() {
  if (!shippingKey?.startsWith("ohk_test_")) return;
  setInterval(async () => {
    try {
      const { rows } =
        await query(`UPDATE lapakserbada.orders SET shipment_checked_at=now() WHERE id IN (
        SELECT id FROM lapakserbada.orders WHERE status='paid'
        AND ((shipment_id IS NULL AND (financials IS NOT NULL OR shipment_checked_at IS NOT NULL)
          AND refund_status IS DISTINCT FROM 'review' AND refund_status IS DISTINCT FROM 'confirmed'
          AND EXISTS(SELECT 1 FROM lapakserbada.quotes q WHERE q.id=orders.id))
          OR (shipment_id IS NOT NULL AND (shipment_status IS NULL OR shipment_status NOT IN ('delivered','cancelled','returned','failed','expired'))))
        AND (shipment_checked_at IS NULL OR shipment_checked_at < now()-interval '4 minutes')
        ORDER BY shipment_checked_at NULLS FIRST LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING id,shipment_id`);
      await Promise.allSettled(
        rows.map(async (order) => {
          if (!order.shipment_id) return processShipment(order.id);
          const response = await fetch(
            "https://api.ongkirhub.com/v1/shipments/" +
              encodeURIComponent(order.shipment_id),
            {
              headers: { Authorization: "Bearer " + shippingKey },
              signal: AbortSignal.timeout(8000),
            },
          );
          if (!response.ok) return;
          const result = await response.json().catch(() => null);
          if (!result) return;
          await saveShipment(order.id, result.data || result);
        }),
      );
    } catch (error) {
      console.error("Sinkronisasi pengiriman:", error.code || error.name);
    }
  }, 60000).unref();
}
