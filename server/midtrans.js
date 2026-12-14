import { createHash } from "node:crypto";
import { equal, fail } from "./security.js";

const key = process.env.MIDTRANS_SERVER_KEY;
export const midtransReady = Boolean(key?.startsWith("SB-"));
export const midtransApp = "https://app.sandbox.midtrans.com";
export const midtransApi = "https://api.sandbox.midtrans.com";
export const midtransAuth =
  "Basic " + Buffer.from((key || "") + ":").toString("base64");
export const paymentMethods = [
  { id: "gopay", label: "GoPay", group: "ewallet" },
  { id: "other_qris", label: "QRIS", group: "ewallet" },
  { id: "shopeepay", label: "ShopeePay", group: "ewallet" },
  { id: "bca_va", label: "BCA Virtual Account", group: "va" },
  { id: "bni_va", label: "BNI Virtual Account", group: "va" },
  { id: "bri_va", label: "BRI Virtual Account", group: "va" },
  { id: "echannel", label: "Mandiri Virtual Account", group: "va" },
  { id: "permata_va", label: "Permata Virtual Account", group: "va" },
  { id: "cimb_va", label: "CIMB Niaga Virtual Account", group: "va" },
  { id: "credit_card", label: "Kartu Kredit / Debit", group: "other" },
  { id: "indomaret", label: "Indomaret", group: "other" },
  { id: "alfamart", label: "Alfamart", group: "other" },
];

export function verifyMidtransNotification(body) {
  if (
    !key ||
    typeof body?.signature_key !== "string" ||
    !/^[a-f0-9]{128}$/.test(body.signature_key)
  )
    fail(403, "Tanda tangan tidak valid.");
  const signature = createHash("sha512")
    .update(body.order_id + body.status_code + body.gross_amount + key)
    .digest("hex");
  if (!equal(signature, body.signature_key))
    fail(403, "Tanda tangan tidak valid.");
}

export async function snapPayment(body) {
  if (!midtransReady) fail(503, "Pembayaran belum tersedia.");
  const response = await fetch(midtransApp + "/snap/v1/transactions", {
    method: "POST",
    headers: {
      Authorization: midtransAuth,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!response?.ok)
    return { rejected: [400, 401, 403, 422].includes(response?.status) };
  const result = await response.json().catch(() => null);
  const url = URL.parse(result?.redirect_url || "");
  if (!url || url.origin !== midtransApp || !result?.token) return {};
  return { url: url.href, token: result.token };
}

export async function paymentStatus(order) {
  if (!midtransReady) fail(503, "Pembayaran belum tersedia.");
  const response = await fetch(
    midtransApi + "/v2/" + encodeURIComponent(order.id) + "/status",
    {
      headers: { Authorization: midtransAuth, Accept: "application/json" },
      signal: AbortSignal.timeout(7000),
    },
  );
  const payment = await response.json().catch(() => ({}));
  if (response.status === 404 || String(payment.status_code) === "404")
    return "missing";
  if (
    !response.ok ||
    payment.order_id !== order.id ||
    Number(payment.gross_amount) !== Number(order.total)
  )
    fail(502, "Status pembayaran belum dapat dikonfirmasi.");
  const status = payment.transaction_status;
  if (
    status === "settlement" ||
    (status === "capture" && payment.fraud_status === "accept")
  )
    return "paid";
  if (status === "cancel") return "cancelled";
  if (["expire", "deny"].includes(status)) return "expired";
  return status;
}
