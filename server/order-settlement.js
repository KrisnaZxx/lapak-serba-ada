import { notify, query, transaction } from "./db.js";
import { fail } from "./security.js";
import { orderWallet, postTransfers, transfer, userWallet } from "./wallet.js";

export function saleFinancials(group, voucher, affiliates) {
  let merchandise = 0;
  const earnings = new Map();
  for (const item of group.items) {
    const sellerDiscount = voucher.owner
      ? voucher.itemDiscounts.get(item) || 0
      : 0;
    const net = item.price * item.quantity - sellerDiscount;
    merchandise += net;
    const affiliate = affiliates.get(item.id);
    if (affiliate)
      earnings.set(affiliate, (earnings.get(affiliate) || 0) + net);
  }
  const commissions = [...earnings].map(([owner, basis]) => ({
    owner,
    basis,
    amount: Math.floor((basis * 3) / 100),
  }));
  const platformFee = Math.floor((merchandise * 5) / 100);
  return {
    seller: group.seller,
    merchandise,
    shipping: group.rate.cost,
    platformFee,
    commissions,
    subsidy: voucher.owner ? 0 : group.discount,
    sellerNet:
      merchandise -
      platformFee -
      commissions.reduce((sum, entry) => sum + entry.amount, 0),
  };
}

export async function fundPaidOrders(client, orders, debit, kind) {
  await postTransfers(
    client,
    orders
      .filter(({ financials }) => financials)
      .map((order) =>
        transfer(kind, order.id, debit, orderWallet(order.id), order.total),
      ),
  );
}

export async function refundEscrow(client, order, amount, suffix = "") {
  if (!order.financials || !amount) return;
  const wallet = order.method === "wallet";
  await postTransfers(client, [
    transfer(
      wallet ? "wallet_order_refund" : "external_refund",
      order.id,
      orderWallet(order.id),
      wallet ? userWallet(order.customer) : "midtrans",
      amount,
      suffix,
    ),
  ]);
}

function saleDistribution(order) {
  const sale = order.financials;
  if (!sale) return [];
  const refund =
    order.refund_status === "confirmed" ? Number(order.refund_amount || 0) : 0;
  const paidForGoods = sale.merchandise - sale.subsidy;
  const goodsRemaining = Math.max(0, paidForGoods - refund);
  // Refund mengurangi barang terlebih dahulu dan mengurangi ongkir jika nominalnya lebih besar.
  const proportional = (amount, retained, total) =>
    Number((BigInt(amount) * BigInt(retained)) / BigInt(total));
  const merchandise = proportional(
    sale.merchandise,
    goodsRemaining,
    paidForGoods,
  );
  const platformFee = Math.floor((merchandise * 5) / 100);
  const commissions = sale.commissions.map(({ owner, amount, basis }) => ({
    owner,
    amount:
      basis === undefined
        ? proportional(amount, merchandise, sale.merchandise)
        : Math.floor(
            (proportional(basis, merchandise, sale.merchandise) * 3) / 100,
          ),
  }));
  const sellerNet =
    merchandise -
    platformFee -
    commissions.reduce((sum, entry) => sum + entry.amount, 0);
  const shipping = sale.shipping - Math.max(0, refund - paidForGoods);
  const escrow = orderWallet(order.id);
  return [
    transfer(
      "platform_voucher",
      order.id,
      "platform",
      escrow,
      merchandise - goodsRemaining,
    ),
    transfer(
      "seller_proceeds",
      order.id,
      escrow,
      userWallet(sale.seller),
      sellerNet,
    ),
    transfer("platform_fee", order.id, escrow, "platform", platformFee),
    transfer("shipping_cost", order.id, escrow, "shipping", shipping),
    ...commissions.map(({ owner, amount }) =>
      transfer(
        "affiliate_commission",
        order.id,
        escrow,
        userWallet(owner),
        amount,
        owner,
      ),
    ),
  ];
}

export async function completeOrder(id, buyer = null) {
  return transaction(async (client) => {
    const {
      rows: [order],
    } = await client.query(
      `SELECT id,customer,shop,status,completed_at,shipment_status,delivered_at,refund_status,refund_amount,total,financials,
      delivered_at<=now()-interval '72 hours' AS due
      FROM lapakserbada.orders WHERE id=$1 AND ($2::uuid IS NULL OR customer=$2) FOR UPDATE`,
      [id, buyer],
    );
    if (!order) fail(404, "Pesanan tidak ditemukan.");
    if (order.completed_at) return order.completed_at;
    if (
      order.status !== "paid" ||
      order.shipment_status !== "delivered" ||
      order.refund_status === "review" ||
      (order.refund_status === "confirmed" &&
        order.refund_amount >= order.total) ||
      (!buyer && (!order.due || !order.financials))
    ) {
      if (!buyer) return null;
      fail(
        409,
        "Pesanan belum dapat diselesaikan. Periksa pengiriman atau status komplain.",
      );
    }
    await postTransfers(client, saleDistribution(order));
    const {
      rows: [completed],
    } = await client.query(
      `UPDATE lapakserbada.orders SET completed_at=now(),completion_source=$2 WHERE id=$1 RETURNING completed_at`,
      [id, buyer ? "buyer" : "automatic"],
    );
    await notify(
      client,
      order.customer,
      "order:" + id + ":completed",
      "Pesanan dari " + order.shop + " selesai.",
    );
    if (order.financials?.seller)
      await notify(
        client,
        order.financials.seller,
        "seller-settlement:" + id,
        "Pesanan selesai. Hasil penjualan tersedia di Wallet.",
      );
    for (const commission of order.financials?.commissions || []) {
      if (commission?.owner && commission.amount > 0) {
        await notify(
          client,
          commission.owner,
          "wallet-affiliate:" + id + ":" + commission.owner,
          `Komisi affiliate sebesar Rp${Number(commission.amount).toLocaleString("id-ID")} telah masuk ke Wallet.`,
        );
      }
    }
    return completed.completed_at;
  });
}

export function startOrderCompletion() {
  setInterval(async () => {
    try {
      const { rows } = await query(
        `SELECT id FROM lapakserbada.orders WHERE status='paid' AND completed_at IS NULL AND shipment_status='delivered'
        AND financials IS NOT NULL
        AND delivered_at<=now()-interval '72 hours' AND refund_status IS DISTINCT FROM 'review'
        AND (refund_status IS DISTINCT FROM 'confirmed' OR refund_amount<total)
        ORDER BY delivered_at LIMIT 25`,
      );
      for (const { id } of rows) {
        try {
          await completeOrder(id);
        } catch (error) {
          console.error("Penyelesaian pesanan:", error.code || error.name);
        }
      }
    } catch (error) {
      console.error("Jadwal penyelesaian pesanan:", error.code || error.name);
    }
  }, 60000).unref();
}
