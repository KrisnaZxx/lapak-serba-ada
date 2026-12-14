import { randomUUID } from "node:crypto";
import { Router } from "express";
import { notify, query, transaction } from "./db.js";
import { midtransReady, paymentStatus, snapPayment } from "./midtrans.js";
import { uuid } from "./products.js";
import {
  clean,
  equal,
  fail,
  limit,
  needUser,
  passwordHash,
  validatePassword,
  verifyTotpCode,
} from "./security.js";

export const wallet = Router();
export const userWallet = (id) => "user:" + id;
export const orderWallet = (id) => "order:" + id;
const topupPrefix = "wallet-";
export const topupIdFromPayment = (id) =>
  id.startsWith(topupPrefix) && uuid.test(id.slice(topupPrefix.length))
    ? id.slice(topupPrefix.length)
    : null;
const withdrawalWallet = (id) => "withdrawal:" + id;
const clearing = new Set(["midtrans", "settled-bank", "melostore", "aidipay", "shipping"]);

export async function walletBalance(id) {
  const {
    rows: [account],
  } = await query(
    "SELECT balance FROM lapakserbada.wallet_accounts WHERE id=$1",
    [id],
  );
  return Math.max(0, Number(account?.balance || 0));
}

export async function postTransfers(client, entries) {
  const transfers = entries.filter(({ amount }) => amount > 0);
  if (!transfers.length) return;
  const accounts = [
    ...new Set(transfers.flatMap(({ debit, credit }) => [debit, credit])),
  ].sort();
  await client.query(
    `INSERT INTO lapakserbada.wallet_accounts(id) SELECT id FROM unnest($1::text[]) AS account(id)
    ORDER BY id ON CONFLICT DO NOTHING`,
    [accounts],
  );
  const { rows } = await client.query(
    "SELECT id,balance FROM lapakserbada.wallet_accounts WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE",
    [accounts],
  );
  const balances = new Map(
    rows.map(({ id, balance }) => [id, BigInt(balance)]),
  );
  for (const { event, debit, credit, amount, kind, reference } of transfers) {
    if (!Number.isSafeInteger(amount))
      throw new Error("Nilai jurnal tidak valid.");
    const result = await client.query(
      `INSERT INTO lapakserbada.wallet_transfers(event_key,debit,credit,amount,kind,reference)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [event, debit, credit, amount, kind, reference],
    );
    if (!result.rowCount) continue;
    const next = balances.get(debit) - BigInt(amount);
    if (
      next < 0n &&
      !clearing.has(debit) &&
      !(debit === "platform" && kind === "platform_voucher")
    )
      fail(409, "Saldo Wallet tidak mencukupi.");
    balances.set(debit, next);
    balances.set(credit, balances.get(credit) + BigInt(amount));
  }
  for (const { id, balance } of rows) {
    if (BigInt(balance) !== balances.get(id))
      await client.query(
        "UPDATE lapakserbada.wallet_accounts SET balance=$2 WHERE id=$1",
        [id, balances.get(id).toString()],
      );
  }
}

export function transfer(kind, reference, debit, credit, amount, suffix = "") {
  return {
    event: kind + ":" + reference + (suffix ? ":" + suffix : ""),
    reference,
    kind,
    debit,
    credit,
    amount,
  };
}

export async function reconcileTopup(order, { allowLatePaid = false } = {}) {
  const canCheckLate =
    allowLatePaid && ["expired", "cancelled", "failed"].includes(order.status);
  if ((order.status !== "pending" && !canCheckLate) || !midtransReady)
    return order.status;
  const status = await paymentStatus({
    id: topupPrefix + order.id,
    total: order.amount,
  });
  if (canCheckLate && status !== "paid") return order.status;
  const expired =
    order.status === "pending" &&
    status === "missing" &&
    Date.now() - new Date(order.created_at).getTime() > 17 * 60000;
  const next = expired ? "expired" : status;
  if (!["paid", "expired", "cancelled"].includes(next)) return order.status;
  return transaction(async (client) => {
    const {
      rows: [updated],
    } = await client.query(
      canCheckLate
        ? `UPDATE lapakserbada.wallet_topups SET status='paid' WHERE id=$1 AND status IN ('expired','cancelled','failed') RETURNING customer,amount`
        : `UPDATE lapakserbada.wallet_topups SET status=$2 WHERE id=$1 AND status='pending' RETURNING customer,amount`,
      canCheckLate ? [order.id] : [order.id, next],
    );
    if (!updated) {
      const {
        rows: [latest],
      } = await client.query(
        "SELECT status FROM lapakserbada.wallet_topups WHERE id=$1",
        [order.id],
      );
      return latest.status;
    }
    if (next === "paid") {
      if (canCheckLate) console.error("Midtrans late topup settled:", order.id);
      await postTransfers(client, [
        transfer(
          "wallet_topup",
          order.id,
          "midtrans",
          userWallet(updated.customer),
          updated.amount,
        ),
      ]);
      await notify(
        client,
        updated.customer,
        "wallet-topup:" + order.id,
        "Isi saldo Wallet berhasil.",
      );
    }
    return next;
  });
}

wallet.get("/", async (req, res) => {
  const user = await needUser(req);
  const account = userWallet(user.id);
  const platform = req.query.source === "platform";
  if (platform && user.role !== "admin") fail(403, "Akses tidak tersedia.");
  const source = platform ? "platform" : account;
  const offset = Math.max(0, Math.min(10000, Number(req.query.offset || 0) || 0));
  const kindFilter = clean(req.query.kind, 40);
  const [
    balance,
    { rows: movements },
    { rows: withdrawals },
    { rows: topups },
    {
      rows: [held],
    },
    {
      rows: [pendingWithdrawals],
    },
    {
      rows: [pendingPpob],
    },
    { rows: bankAccounts },
  ] = await Promise.all([
    walletBalance(source),
    query(
      `SELECT kind,reference,created_at,CASE WHEN credit=$1 THEN amount ELSE -amount END AS amount
      FROM lapakserbada.wallet_transfers
      WHERE (debit=$1 OR credit=$1) AND ($2='' OR kind=$2)
      ORDER BY created_at DESC,event_key DESC LIMIT 21 OFFSET $3`,
      [source, kindFilter, offset],
    ),
    query(
      `SELECT id,amount,bank,account_name,right(account_number,4) AS last_digits,status,reference,created_at
      FROM lapakserbada.wallet_withdrawals WHERE customer=$1 AND source=$2 ORDER BY created_at DESC LIMIT 30`,
      [user.id, platform ? "platform" : "user"],
    ),
    platform
      ? { rows: [] }
      : query(
          `SELECT id,amount,status,payment_url,created_at FROM lapakserbada.wallet_topups
      WHERE customer=$1 ORDER BY created_at DESC LIMIT 20`,
          [user.id],
        ),
    platform
      ? { rows: [{ amount: 0, disputed: 0 }] }
      : query(
          `SELECT
            COALESCE(sum(
              CASE WHEN refund_status IS DISTINCT FROM 'review' THEN
                GREATEST(0, floor((financials->>'sellerNet')::bigint * (total - COALESCE(refund_amount,0))::numeric / NULLIF(total,0))::bigint)
              ELSE 0 END
            ),0)::text AS amount,
            COALESCE(sum(
              CASE WHEN refund_status='review' THEN
                GREATEST(0, floor((financials->>'sellerNet')::bigint * (total - COALESCE(refund_amount,0))::numeric / NULLIF(total,0))::bigint)
              ELSE 0 END
            ),0)::text AS disputed
          FROM lapakserbada.orders
          WHERE financials->>'seller'=$1 AND status='paid' AND completed_at IS NULL
            AND (refund_status IS DISTINCT FROM 'confirmed' OR refund_amount<total)`,
          [user.id],
        ),
    query(
      `SELECT COALESCE(sum(amount),0)::text AS amount
      FROM lapakserbada.wallet_withdrawals
      WHERE customer=$1 AND source=$2 AND status IN ('requested','processing')`,
      [user.id, platform ? "platform" : "user"],
    ),
    platform
      ? { rows: [{ amount: 0 }] }
      : query(
          `SELECT COALESCE(sum(price),0)::text AS amount
          FROM lapakserbada.ppob_orders WHERE customer=$1 AND status='pending' AND payment_method='wallet'`,
          [user.id],
        ),
    platform
      ? { rows: [] }
      : query(
          `SELECT id,bank,account_name,account_number FROM lapakserbada.user_bank_accounts
          WHERE customer=$1 ORDER BY created_at DESC LIMIT 5`,
          [user.id],
        ),
  ]);
  res.json({
    balance,
    held: held.amount,
    disputed: held.disputed,
    pendingWithdrawals: pendingWithdrawals.amount,
    pendingPpob: pendingPpob.amount,
    bankAccounts,
    movements: movements.slice(0, 20),
    hasMoreMovements: movements.length > 20,
    withdrawals,
    topups,
    topupReady: midtransReady,
  });
});

wallet.post("/topups", async (req, res) => {
  const user = await needUser(req);
  if (!midtransReady) fail(503, "Isi saldo belum tersedia.");
  const { id, amount } = req.body || {};
  if (
    typeof id !== "string" ||
    !uuid.test(id) ||
    !Number.isSafeInteger(amount) ||
    amount < 10000 ||
    amount > 2000000
  )
    fail(400, "Masukkan nominal top up antara Rp10.000 dan Rp2.000.000.");
  await limit("wallet-topup:" + user.id, 10, 15);
  const result = await query(
    "INSERT INTO lapakserbada.wallet_topups(id,customer,amount) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
    [id, user.id, amount],
  );
  if (!result.rowCount) {
    const {
      rows: [existing],
    } = await query(
      "SELECT status,payment_url FROM lapakserbada.wallet_topups WHERE id=$1 AND customer=$2 AND amount=$3",
      [id, user.id, amount],
    );
    if (!existing) fail(409, "Permintaan isi saldo berubah.");
    return res.json({ id, status: existing.status, url: existing.payment_url });
  }
  const payment = await snapPayment({
    transaction_details: { order_id: topupPrefix + id, gross_amount: amount },
    item_details: [
      { id: "wallet", name: "Isi saldo Wallet", price: amount, quantity: 1 },
    ],
    enabled_payments: ["bca_va", "bni_va", "gopay"],
    page_expiry: { duration: 15, unit: "minute" },
    expiry: { duration: 15, unit: "minute" },
    callbacks: {
      finish: process.env.PUBLIC_ORIGIN + "/users/wallet?topup=" + id,
    },
  });
  if (payment.rejected) {
    await query(
      "UPDATE lapakserbada.wallet_topups SET status='failed' WHERE id=$1 AND status='pending'",
      [id],
    );
    fail(502, "Isi saldo belum dapat dibuat.");
  }
  if (payment.url)
    await query(
      "UPDATE lapakserbada.wallet_topups SET payment_url=$2 WHERE id=$1",
      [id, payment.url],
    );
  res
    .status(payment.url ? 201 : 202)
    .json({ id, status: "pending", url: payment.url || null });
});

wallet.post("/topups/:id/check", async (req, res) => {
  const user = await needUser(req);
  await limit("wallet-check:" + user.id, 30, 15);
  if (!uuid.test(req.params.id)) fail(404, "Isi saldo tidak ditemukan.");
  const {
    rows: [order],
  } = await query(
    "SELECT * FROM lapakserbada.wallet_topups WHERE id=$1 AND customer=$2",
    [req.params.id, user.id],
  );
  if (!order) fail(404, "Isi saldo tidak ditemukan.");
  res.json({ status: await reconcileTopup(order) });
});

wallet.post("/topups/:id/cancel", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Isi saldo tidak ditemukan.");
  const { rowCount } = await query(
    `UPDATE lapakserbada.wallet_topups SET status='cancelled'
    WHERE id=$1 AND customer=$2 AND status='pending'`,
    [req.params.id, user.id],
  );
  if (!rowCount) fail(409, "Isi saldo tidak dapat dibatalkan.");
  res.json({ status: "cancelled" });
});

wallet.post("/withdrawals", async (req, res) => {
  const user = await needUser(req);
  const { id, amount, source = "user", password, saveBank } = req.body || {};
  if (source === "platform" && user.role !== "admin")
    fail(403, "Akses tidak tersedia.");
  validatePassword(password);
  const bank = clean(req.body?.bank, 50);
  const name = clean(req.body?.name, 80);
  const number = clean(req.body?.number, 32).replaceAll(" ", "");
  const minAmount = source === "platform" ? 1 : 10000;
  if (
    typeof id !== "string" ||
    !uuid.test(id) ||
    !["user", "platform"].includes(source) ||
    !Number.isSafeInteger(amount) ||
    amount < minAmount ||
    amount > 100000000 ||
    !bank ||
    name.length < 2 ||
    !/^\d{6,20}$/.test(number)
  )
    fail(
      400,
      source === "platform"
        ? "Periksa nominal penarikan dan detail rekening bank."
        : "Minimal penarikan Rp10.000. Periksa nominal dan detail rekening bank.",
    );
  await limit("wallet-withdrawal:" + user.id, 8, 60);
  const {
    rows: [account],
  } = await query(
    "SELECT password, totp_enabled, totp_secret FROM lapakserbada.users WHERE id=$1",
    [user.id],
  );
  if (
    !account ||
    !equal(
      account.password,
      await passwordHash(password, account.password.split(":")[0]),
    )
  )
    fail(403, "Kata sandi saat ini tidak cocok.");
  if (
    account.totp_enabled &&
    !verifyTotpCode(account.totp_secret, req.body?.totpCode)
  )
    fail(403, "Masukkan kode 6 digit Authenticator App yang valid.");
  const destination = withdrawalWallet(id);
  const debit = source === "platform" ? "platform" : userWallet(user.id);
  const status = await transaction(async (client) => {
    const inserted = await client.query(
      `INSERT INTO lapakserbada.wallet_withdrawals(id,customer,source,amount,bank,account_name,account_number)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [id, user.id, source, amount, bank, name, number],
    );
    if (!inserted.rowCount) {
      const {
        rows: [existing],
      } = await client.query(
        `SELECT status FROM lapakserbada.wallet_withdrawals WHERE id=$1 AND customer=$2 AND source=$3
        AND amount=$4 AND bank=$5 AND account_name=$6 AND account_number=$7`,
        [id, user.id, source, amount, bank, name, number],
      );
      if (!existing) fail(409, "Permintaan penarikan berubah.");
      return existing.status;
    }
    await postTransfers(client, [
      transfer("withdrawal_hold", id, debit, destination, amount),
    ]);
    if (saveBank === true && source === "user") {
      const { rows: existingBanks } = await client.query(
        "SELECT id,bank,account_number FROM lapakserbada.user_bank_accounts WHERE customer=$1",
        [user.id],
      );
      const duplicate = existingBanks.some(
        (b) => b.bank === bank && b.account_number === number,
      );
      if (!duplicate && existingBanks.length < 5) {
        await client.query(
          `INSERT INTO lapakserbada.user_bank_accounts(id,customer,bank,account_name,account_number)
          VALUES($1,$2,$3,$4,$5)`,
          [randomUUID(), user.id, bank, name, number],
        );
      }
    }
    return "requested";
  });
  res.status(201).json({ id, status });
});

wallet.post("/withdrawals/:id/cancel", async (req, res) => {
  const user = await needUser(req);
  const id = req.params.id;
  if (!uuid.test(id)) fail(404, "Penarikan tidak ditemukan.");
  await transaction(async (client) => {
    const {
      rows: [order],
    } = await client.query(
      `SELECT * FROM lapakserbada.wallet_withdrawals WHERE id=$1 AND customer=$2 FOR UPDATE`,
      [id, user.id],
    );
    if (!order || order.status !== "requested")
      fail(409, "Penarikan sudah diproses atau tidak dapat dibatalkan.");
    await client.query(
      `UPDATE lapakserbada.wallet_withdrawals SET status='rejected',reference='Dibatalkan oleh pengguna',updated_at=now() WHERE id=$1`,
      [id],
    );
    const credit =
      order.source === "platform" ? "platform" : userWallet(order.customer);
    await postTransfers(client, [
      transfer(
        "withdrawal_rejected",
        id,
        withdrawalWallet(id),
        credit,
        order.amount,
      ),
    ]);
  });
  res.json({ status: "rejected" });
});

wallet.delete("/bank-accounts/:id", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Rekening tidak ditemukan.");
  await query(
    "DELETE FROM lapakserbada.user_bank_accounts WHERE id=$1 AND customer=$2",
    [req.params.id, user.id],
  );
  res.json({ ok: true });
});

wallet.get("/admin/withdrawals", async (req, res) => {
  await needUser(req, "admin");
  const { rows } = await query(
    `SELECT w.id,w.customer,w.source,w.amount,w.bank,w.account_name,
    CASE WHEN w.status IN ('requested','processing') THEN w.account_number ELSE right(w.account_number,4) END AS account_number,
    w.status,w.reference,w.processed_by,w.created_at,u.name AS requester,u.email AS requester_email,p.name AS processor_name
    FROM lapakserbada.wallet_withdrawals w
    JOIN lapakserbada.users u ON u.id=w.customer
    LEFT JOIN lapakserbada.users p ON p.id=w.processed_by
    ORDER BY (w.status IN ('requested','processing')) DESC,w.created_at DESC LIMIT 100`,
  );
  res.json({ withdrawals: rows });
});

wallet.post("/admin/withdrawals/:id", async (req, res) => {
  const admin = await needUser(req, "admin");
  const id = req.params.id;
  const status = req.body?.status;
  const reference = clean(req.body?.reference, 100);
  if (
    !uuid.test(id) ||
    !["processing", "release", "paid", "rejected"].includes(status) ||
    (["paid", "rejected"].includes(status) && reference.length < 3)
  )
    fail(400, "Masukkan referensi transfer atau alasan penolakan.");
  try {
    await transaction(async (client) => {
      const {
        rows: [order],
      } = await client.query(
        "SELECT * FROM lapakserbada.wallet_withdrawals WHERE id=$1 FOR UPDATE",
        [id],
      );
      if (!order) fail(404, "Pengajuan tidak ditemukan.");
      if (status === "release") {
        if (order.status !== "processing")
          fail(409, "Pengajuan tidak sedang dalam status diproses.");
        await client.query(
          `UPDATE lapakserbada.wallet_withdrawals SET status='requested',processed_by=NULL,updated_at=now() WHERE id=$1`,
          [id],
        );
        return;
      }
      if (
        order.status === status &&
        order.processed_by === admin.id &&
        (status === "processing" || order.reference === reference)
      )
        return;
      const canDecide =
        order.status === "processing" && order.processed_by === admin.id;
      if (
        (status === "processing" && order.status !== "requested") ||
        (status === "paid" && !canDecide) ||
        (status === "rejected" && order.status !== "requested" && !canDecide)
      )
        fail(409, "Pengajuan sudah diambil atau diputuskan.");
      await client.query(
        `UPDATE lapakserbada.wallet_withdrawals SET status=$2,processed_by=$3,reference=$4,updated_at=now() WHERE id=$1`,
        [id, status, admin.id, reference || null],
      );
      if (status !== "processing") {
        const returned =
          order.source === "platform" ? "platform" : userWallet(order.customer);
        const credit = status === "paid" ? "settled-bank" : returned;
        await postTransfers(client, [
          transfer(
            "withdrawal_" + status,
            id,
            withdrawalWallet(id),
            credit,
            order.amount,
          ),
        ]);
        await notify(
          client,
          order.customer,
          "withdrawal:" + id + ":" + status,
          status === "paid"
            ? "Transfer penarikan Wallet sudah tercatat."
            : "Penarikan ditolak. Dana kembali tersedia.",
        );
      }
    });
  } catch (error) {
    if (error.code === "23505")
      fail(409, "Referensi transfer sudah digunakan.");
    throw error;
  }
  res.json({ status: status === "release" ? "requested" : status });
});

export function startWalletChecks() {
  if (!midtransReady) return;
  setInterval(async () => {
    try {
      const { rows } =
        await query(`UPDATE lapakserbada.wallet_topups SET checked_at=now() WHERE id IN (
      SELECT id FROM lapakserbada.wallet_topups WHERE status='pending' AND created_at<now()-interval '15 seconds'
      AND (checked_at IS NULL OR checked_at<now()-interval '2 minutes') ORDER BY checked_at NULLS FIRST LIMIT 10
      FOR UPDATE SKIP LOCKED) RETURNING *`);
      await Promise.allSettled(rows.map(reconcileTopup));
    } catch (error) {
      console.error("Status top up Wallet:", error.code || error.name);
    }
  }, 60000).unref();
}
