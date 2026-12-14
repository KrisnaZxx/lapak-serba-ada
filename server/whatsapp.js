import { randomInt } from "node:crypto";
import { Router } from "express";
import { query, transaction } from "./db.js";
import {
  equal,
  fail,
  limit,
  needUser,
  otpDigest,
  passwordHash,
  turnstile,
  validateNewPassword,
  validatePassword,
} from "./security.js";

export const whatsapp = Router();
const baseUrl = process.env.WHATSAPP_BASE_URL?.replace(/\/$/, "");
const configuredSession = process.env.WHATSAPP_SESSION;
const key = process.env.WHATSAPP_API_KEY;
export const whatsappConfigured = Boolean(
  baseUrl?.startsWith("https://") && key,
);
let activeSession = configuredSession || "default";
let sessionCheckedAt = 0;

async function discoverWorkingSession() {
  const response = await fetch(baseUrl + "/api/sessions?all=true", {
    headers: { "X-Api-Key": key, Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
  }).catch(() => null);
  if (!response?.ok) return null;
  const list = await response.json().catch(() => null);
  if (!Array.isArray(list)) return null;
  const working =
    list.find((s) => s?.status === "WORKING" && s?.name === configuredSession) ||
    list.find((s) => s?.status === "WORKING");
  if (working?.name) {
    activeSession = working.name;
    sessionCheckedAt = Date.now();
    return working.name;
  }
  return null;
}

async function postSendText(sessionName, phone, text) {
  return fetch(baseUrl + "/api/sendText", {
    method: "POST",
    headers: { "X-Api-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      session: sessionName,
      chatId: phone + "@c.us",
      text,
    }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
}

function phoneOf(input) {
  const digits =
    typeof input === "string" && input.length <= 24
      ? input.replace(/[ +()-]/g, "").replace(/^08/, "628")
      : "";
  if (!/^628\d{7,12}$/.test(digits))
    fail(400, "Masukkan nomor WhatsApp Indonesia yang valid.");
  return digits;
}

async function send(phone, text) {
  if (!whatsappConfigured) fail(503, "Layanan WhatsApp belum tersedia.");
  if (!activeSession || Date.now() - sessionCheckedAt > 10 * 60000) {
    await discoverWorkingSession();
  }
  let response = await postSendText(activeSession, phone, text);
  if (!response?.ok) {
    const recovered = await discoverWorkingSession();
    if (recovered && recovered !== activeSession) {
      response = await postSendText(recovered, phone, text);
    } else if (recovered && (!response || response.status === 422 || response.status === 404)) {
      response = await postSendText(recovered, phone, text);
    }
  }
  if (!response?.ok) {
    const errText = response ? await response.text().catch(() => "") : "timeout";
    console.error("WAHA sendText gagal:", activeSession, response?.status || 0, errText.slice(0, 240));
    fail(
      503,
      "Layanan WhatsApp sedang terputus (sesi WAHA perlu dihubungkan ulang). Coba lagi sebentar.",
    );
  }
}

async function issueCode(scope, purpose, phone, owner) {
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const data = { phone, owner };
  const { rowCount } = await query(
    `INSERT INTO lapakserbada.challenges(email,purpose,digest,data,expires_at)
    VALUES($1,$2,$3,$4,now()+interval '10 minutes') ON CONFLICT(email,purpose) DO UPDATE
    SET digest=excluded.digest,data=excluded.data,expires_at=excluded.expires_at,sent_at=now(),attempts=0
    WHERE challenges.sent_at < now()-interval '60 seconds'`,
    [scope, purpose, otpDigest(scope, purpose, code), data],
  );
  if (!rowCount) fail(429, "Tunggu satu menit sebelum meminta kode lagi.");
  try {
    await send(
      phone,
      "Kode Lapak Serba Ada: " + code + ". Berlaku 10 menit. Jangan bagikan kode ini.",
    );
  } catch (err) {
    await query(
      "DELETE FROM lapakserbada.challenges WHERE email=$1 AND purpose=$2",
      [scope, purpose],
    ).catch(() => {});
    throw err;
  }
}

async function verifyCode(scope, purpose, code, change) {
  if (!/^\d{6}$/.test(String(code))) fail(400, "Masukkan kode enam digit.");
  const ok = await transaction(async (client) => {
    const {
      rows: [row],
    } = await client.query(
      `UPDATE lapakserbada.challenges SET attempts=attempts+1
      WHERE email=$1 AND purpose=$2 AND expires_at>now() AND attempts<5 RETURNING digest,data`,
      [scope, purpose],
    );
    if (!row || !equal(row.digest, otpDigest(scope, purpose, String(code))))
      return false;
    await client.query(
      "DELETE FROM lapakserbada.challenges WHERE email=$1 AND purpose=$2",
      [scope, purpose],
    );
    return change(client, row.data);
  });
  if (!ok) fail(400, "Kode tidak valid atau sudah kedaluwarsa.");
}

whatsapp.get("/", async (req, res) => {
  const user = await needUser(req);
  const {
    rows: [row],
  } = await query(
    "SELECT whatsapp,whatsapp_updates FROM lapakserbada.users WHERE id=$1",
    [user.id],
  );
  res.json({
    phone: row.whatsapp,
    updates: row.whatsapp_updates,
    configured: whatsappConfigured,
  });
});

whatsapp.post("/code", async (req, res) => {
  const user = await needUser(req);
  const phone = phoneOf(req.body?.phone);
  validatePassword(req.body?.password);
  await limit("wa-verify-user:" + user.id, 4, 60);
  const {
    rows: [current],
  } = await query("SELECT password FROM lapakserbada.users WHERE id=$1", [
    user.id,
  ]);
  if (
    !current ||
    !equal(
      current.password,
      await passwordHash(req.body.password, current.password.split(":")[0]),
    )
  )
    fail(403, "Kata sandi saat ini tidak cocok.");
  await limit("wa-verify-phone:" + phone, 4, 60);
  await issueCode(user.id, "whatsapp-verify", phone, user.id);
  res.json({ accepted: true });
});

whatsapp.post("/verify", async (req, res) => {
  const user = await needUser(req);
  await limit("wa-verify-attempt:" + user.id, 12, 60);
  try {
    await verifyCode(
      user.id,
      "whatsapp-verify",
      req.body?.code,
      async (client, data) => {
        const result = await client.query(
          "UPDATE lapakserbada.users SET whatsapp=$2,whatsapp_updates=false WHERE id=$1",
          [user.id, data.phone],
        );
        return result.rowCount > 0;
      },
    );
  } catch (error) {
    if (error.code === "23505")
      fail(409, "Nomor ini sudah terhubung ke akun lain.");
    throw error;
  }
  res.json({ ok: true });
});

whatsapp.post("/preferences", async (req, res) => {
  const user = await needUser(req);
  if (typeof req.body?.updates !== "boolean")
    fail(400, "Pilih preferensi WhatsApp.");
  const result = await query(
    `UPDATE lapakserbada.users SET whatsapp_updates=$2,whatsapp=CASE WHEN $3 THEN NULL ELSE whatsapp END
    WHERE id=$1 AND whatsapp IS NOT NULL`,
    [
      user.id,
      req.body.updates && req.body.remove !== true,
      req.body.remove === true,
    ],
  );
  if (!result.rowCount) fail(409, "Verifikasi nomor WhatsApp dahulu.");
  res.json({ ok: true });
});

whatsapp.post("/reset-code", async (req, res) => {
  if (!whatsappConfigured) fail(503, "Pemulihan WhatsApp belum tersedia.");
  const phone = phoneOf(req.body?.phone);
  await limit("wa-reset-ip:" + req.ip, 12, 60);
  await turnstile(req.body?.token, "reset");
  await limit("wa-reset-phone:" + phone, 3, 60);
  const {
    rows: [user],
  } = await query("SELECT id FROM lapakserbada.users WHERE whatsapp=$1", [
    phone,
  ]);
  if (user)
    await issueCode(phone, "whatsapp-reset", phone, user.id).catch((error) => {
      if (error.status !== 503) throw error;
    });
  res.json({ accepted: true });
});

whatsapp.post("/reset", async (req, res) => {
  const phone = phoneOf(req.body?.phone);
  validateNewPassword(req.body?.password);
  await limit("wa-reset-verify-ip:" + req.ip, 20, 60);
  await limit("wa-reset-verify-phone:" + phone, 10, 60);
  await verifyCode(
    phone,
    "whatsapp-reset",
    req.body?.code,
    async (client, data) => {
      const result = await client.query(
        "UPDATE lapakserbada.users SET password=$3 WHERE id=$1 AND whatsapp=$2",
        [data.owner, phone, await passwordHash(req.body.password)],
      );
      if (result.rowCount)
        await client.query(
          "DELETE FROM lapakserbada.sessions WHERE user_id=$1",
          [data.owner],
        );
      return result.rowCount > 0;
    },
  );
  res.json({ ok: true });
});

export function startWhatsAppNotifications() {
  if (!whatsappConfigured) return;
  setInterval(async () => {
    try {
      const { rows } = await query(`WITH batch AS (
        SELECT recipient,event_key FROM lapakserbada.whatsapp_outbox WHERE state='queued'
        ORDER BY created_at LIMIT 8 FOR UPDATE SKIP LOCKED
      ) UPDATE lapakserbada.whatsapp_outbox o SET state='sending' FROM batch b
      WHERE o.recipient=b.recipient AND o.event_key=b.event_key RETURNING o.*`);
      for (const row of rows) {
        const { rowCount } = await query(
          "SELECT 1 FROM lapakserbada.users WHERE id=$1 AND whatsapp=$2 AND whatsapp_updates",
          [row.recipient, row.phone],
        );
        // shortcut: satu percobaan kirim, ulang otomatis perlu idempotensi dari WAHA.
        const state = rowCount
          ? await send(row.phone, "Lapak Serba Ada: " + row.message).then(
              () => "sent",
              () => "failed",
            )
          : "skipped";
        await query(
          "UPDATE lapakserbada.whatsapp_outbox SET state=$3 WHERE recipient=$1 AND event_key=$2",
          [row.recipient, row.event_key, state],
        );
      }
    } catch (error) {
      console.error("Notifikasi WhatsApp:", error.code || error.name);
    }
  }, 60000).unref();
}
