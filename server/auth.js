import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
} from "node:crypto";
import { Router } from "express";
import QRCode from "qrcode";
import { query, transaction } from "./db.js";
import {
  clean,
  cookieOptions,
  digest,
  emailOf,
  equal,
  fail,
  generateTotpSecret,
  limit,
  needUser,
  otpDigest,
  passwordHash,
  sessionToken,
  sessionUser,
  signChallenge2fa,
  turnstile,
  usernameOf,
  validateNewPassword,
  validatePassword,
  verifyChallenge2fa,
  verifyTotpCode,
} from "./security.js";
import { whatsappConfigured } from "./whatsapp.js";
import { mailConfigured, sendAccountCode } from "./mail.js";

export const auth = Router();
const invalidCode = "Kode tidak valid atau sudah kedaluwarsa.";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function recordFailedPassword(key) {
  const { rows } = await query(
    `INSERT INTO lapakserbada.limits VALUES ($1,1,now()+interval '15 minutes')
     ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN limits.expires_at<=now() THEN 1 ELSE limits.hits+1 END,
     expires_at=CASE WHEN limits.expires_at<=now() THEN excluded.expires_at ELSE limits.expires_at END
     RETURNING hits`,
    [digest("pwfail:" + key)],
  );
  const hits = rows[0]?.hits || 1;
  const delayMs = Math.min(5000, hits * 800);
  await sleep(delayMs);
  return Math.ceil(delayMs / 1000) + Math.min(10, hits);
}
async function clearFailedPassword(key) {
  await query("DELETE FROM lapakserbada.limits WHERE key=$1", [
    digest("pwfail:" + key),
  ]).catch(() => {});
}

async function sendCode(email, purpose, code) {
  if (!mailConfigured) fail(503, "Layanan email akun belum dikonfigurasi.");
  try {
    await sendAccountCode(email, purpose, code);
  } catch {
    fail(503, "Kode belum bisa dikirim. Coba lagi dalam satu menit.");
  }
}

const googleConfigured = () =>
  Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const googleRedirectUri = () =>
  `${(process.env.PUBLIC_ORIGIN || "").replace(/\/+$/, "")}/api/auth/google/callback`;

export function safeOauthNext(raw) {
  if (typeof raw !== "string") return "/users";
  const trimmed = raw.trim().slice(0, 240);
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/api/") ||
    /[\r\n]/.test(trimmed)
  )
    return "/users";
  return trimmed;
}

export function signOauthState(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET)
    .update("oauth:" + payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyOauthState(token) {
  if (typeof token !== "string") return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", process.env.AUTH_SECRET)
    .update("oauth:" + payload)
    .digest("base64url");
  if (!equal(sig, expected)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp < Date.now())
      return null;
    return parsed;
  } catch {
    return null;
  }
}

export function pkceChallenge(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}

function readCookie(req, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`).exec(
    req.headers.cookie || "",
  );
  return match ? decodeURIComponent(match[1]) : "";
}

auth.get("/session", async (req, res) =>
  res.json({
    user: await sessionUser(req),
    siteKey: process.env.TURNSTILE_SITE_KEY || "",
    whatsappReady: whatsappConfigured,
    googleReady: googleConfigured(),
    registrationReady: Boolean(
      mailConfigured &&
      process.env.TURNSTILE_SITE_KEY &&
      process.env.TURNSTILE_SECRET_KEY,
    ),
  }),
);

auth.post("/profile", async (req, res) => {
  const user = await sessionUser(req);
  if (!user) fail(401, "Masuk untuk melanjutkan.");
  const name = clean(req.body?.name, 80);
  const username =
    req.body?.username === undefined || req.body.username === user.username
      ? user.username
      : usernameOf(req.body.username);
  if (name.length < 2) fail(400, "Masukkan nama minimal 2 karakter.");
  if (!username)
    fail(400, "Username harus 3–24 karakter: huruf, angka, atau garis bawah.");
  await limit("profile:" + user.id, 15, 60);
  await query(
    "UPDATE lapakserbada.users SET name=$2,username=$3 WHERE id=$1",
    [user.id, name, username],
  ).catch(usernameConflict);
  res.json({ user: { ...user, name, username } });
});

function usernameConflict(error) {
  if (error.code === "23505" && error.constraint === "users_username_unique")
    fail(409, "Username sudah digunakan.");
  throw error;
}

auth.post("/change-password", async (req, res) => {
  const user = await sessionUser(req);
  if (!user) fail(401, "Masuk untuk melanjutkan.");
  const { currentPassword, newPassword, totpCode } = req.body || {};
  validatePassword(currentPassword);
  validateNewPassword(newPassword);
  if (currentPassword === newPassword)
    fail(400, "Kata sandi baru harus berbeda dari kata sandi saat ini.");
  await limit("change-pw:" + user.id, 10, 15);
  const {
    rows: [account],
  } = await query(
    "SELECT password, totp_enabled, totp_secret FROM lapakserbada.users WHERE id=$1",
    [user.id],
  );
  const calculated = await passwordHash(
    currentPassword,
    account?.password.split(":")[0] || "00000000000000000000000000000000",
  );
  if (!account || !equal(account.password, calculated)) {
    const retryAfter = await recordFailedPassword("chg:" + user.id);
    throw Object.assign(
      new Error(`Kata sandi saat ini salah. Tunggu ${retryAfter} detik sebelum mencoba lagi.`),
      { status: 401 },
    );
  }
  await clearFailedPassword("chg:" + user.id);
  if (
    account.totp_enabled &&
    !verifyTotpCode(account.totp_secret, totpCode)
  )
    fail(403, "Masukkan kode 6 digit Authenticator App yang valid.");
  const nextHash = await passwordHash(newPassword);
  const currentToken = sessionToken(req);
  await transaction(async (client) => {
    await client.query(
      "UPDATE lapakserbada.users SET password=$2 WHERE id=$1",
      [user.id, nextHash],
    );
    if (currentToken) {
      await client.query(
        "DELETE FROM lapakserbada.sessions WHERE user_id=$1 AND digest<>$2",
        [user.id, digest(currentToken)],
      );
    }
  });
  res.json({ ok: true });
});

auth.get("/check-username", async (req, res) => {
  await limit("check-user-ip:" + req.ip, 40, 60);
  const raw = clean(req.query.username, 24);
  const username = usernameOf(raw);
  if (!username)
    return res.json({ valid: false, available: false });
  const { rowCount } = await query(
    "SELECT 1 FROM lapakserbada.users WHERE lower(username)=$1",
    [username],
  );
  res.json({ valid: true, available: rowCount === 0 });
});

auth.post("/code", async (req, res) => {
  const { purpose, token, password } = req.body || {};
  const email = emailOf(req.body?.email);
  const name = clean(req.body?.name, 80);
  const rawUsername = clean(req.body?.username, 24);
  const username = rawUsername ? usernameOf(rawUsername) : "";
  if (
    !["register", "reset"].includes(purpose) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  )
    fail(400, "Masukkan alamat email yang valid.");
  await limit("code-ip:" + req.ip, 12, 60);
  await turnstile(token, purpose);
  await limit("code-email:" + email, 3, 60);
  if (purpose === "register") {
    if (!name) fail(400, "Masukkan nama lengkap.");
    if (!username)
      fail(
        400,
        "Username wajib diisi (3–24 karakter: huruf, angka, atau garis bawah).",
      );
    validateNewPassword(password);
  }
  if (
    purpose === "register" &&
    username &&
    (
      await query(
        "SELECT 1 FROM lapakserbada.users WHERE lower(username)=$1",
        [username],
      )
    ).rowCount
  )
    fail(409, "Username sudah digunakan.");
  const user = (
    await query("SELECT id FROM lapakserbada.users WHERE email=$1", [email])
  ).rows[0];
  if (purpose === "register" && user)
    fail(409, "Email sudah terdaftar. Silakan masuk dengan akun kamu.");
  if (purpose === "reset" && !user) return res.json({ accepted: true });
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const codeDigest = otpDigest(email, purpose, code);
  const data =
    purpose === "register"
      ? { name, username, password: await passwordHash(password) }
      : {};
  const { rowCount } = await query(
    `INSERT INTO lapakserbada.challenges(email,purpose,digest,data,expires_at)
    VALUES ($1,$2,$3,$4,now()+interval '10 minutes') ON CONFLICT(email,purpose) DO UPDATE
    SET digest=excluded.digest,data=excluded.data,expires_at=excluded.expires_at,sent_at=now(),attempts=0
    WHERE challenges.sent_at < now()-interval '60 seconds'`,
    [email, purpose, codeDigest, data],
  );
  if (!rowCount) fail(429, "Tunggu satu menit sebelum meminta kode lagi.");
  try {
    await sendCode(email, purpose, code);
  } catch (error) {
    await query(
      "DELETE FROM lapakserbada.challenges WHERE email=$1 AND purpose=$2 AND digest=$3",
      [email, purpose, codeDigest],
    ).catch(() => {});
    throw error;
  }
  res.json({ accepted: true });
});

auth.post("/resend", async (req, res) => {
  const { purpose } = req.body || {};
  const email = emailOf(req.body?.email);
  if (
    !["register", "reset"].includes(purpose) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  )
    fail(400, "Masukkan alamat email yang valid.");
  await limit("resend-ip:" + req.ip, 8, 60);
  await limit("resend-email:" + email, 3, 60);
  const existing = (
    await query(
      "SELECT sent_at FROM lapakserbada.challenges WHERE email=$1 AND purpose=$2",
      [email, purpose],
    )
  ).rows[0];
  if (!existing) return res.json({ accepted: true });
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const codeDigest = otpDigest(email, purpose, code);
  const { rowCount } = await query(
    `UPDATE lapakserbada.challenges
     SET digest=$3, expires_at=now()+interval '10 minutes', sent_at=now(), attempts=0
     WHERE email=$1 AND purpose=$2 AND sent_at < now()-interval '60 seconds'`,
    [email, purpose, codeDigest],
  );
  if (!rowCount) fail(429, "Tunggu satu menit sebelum meminta kode lagi.");
  await sendCode(email, purpose, code);
  res.json({ accepted: true });
});

auth.post("/verify", async (req, res) => {
  const { purpose, code, password } = req.body || {};
  const email = emailOf(req.body?.email);
  if (!["register", "reset"].includes(purpose) || !/^\d{6}$/.test(String(code)))
    fail(400, invalidCode);
  await limit("verify-ip:" + req.ip, 30, 60);
  if (purpose === "reset") validateNewPassword(password);
  const verified = await transaction(async (client) => {
    const values = [email, purpose];
    const {
      rows: [challenge],
    } = await client.query(
      `UPDATE lapakserbada.challenges SET attempts=attempts+1
      WHERE email=$1 AND purpose=$2 AND expires_at>now() AND attempts<5 RETURNING digest,data`,
      values,
    );
    if (
      !challenge ||
      !equal(challenge.digest, otpDigest(email, purpose, String(code)))
    )
      return false;
    await client.query(
      "DELETE FROM lapakserbada.challenges WHERE email=$1 AND purpose=$2",
      values,
    );
    if (purpose === "register") {
      const role =
        email === emailOf(process.env.ADMIN_EMAIL) ? "admin" : "customer";
      const id = randomUUID();
      const baseHandle = (challenge.data.name || email.split("@")[0] || "user")
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "")
        .slice(0, 14);
      const autoUsername =
        (baseHandle.length >= 3 ? baseHandle : "user") +
        "_" +
        id.slice(0, 6);
      const finalUsername = challenge.data.username || autoUsername;
      const {
        rows: [created],
      } = await client.query(
        `INSERT INTO lapakserbada.users(id,email,name,password,role,username)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(email) DO NOTHING
        RETURNING id,name,username,email,role`,
        [
          id,
          email,
          challenge.data.name,
          challenge.data.password,
          role,
          finalUsername,
        ],
      );
      if (created) {
        const session = randomBytes(32).toString("base64url");
        await client.query(
          "INSERT INTO lapakserbada.sessions VALUES($1,$2,now()+interval '7 days')",
          [digest(session), created.id],
        );
        return { ok: true, session, user: { ...created, avatar_id: null } };
      }
      return { ok: true };
    } else {
      const {
        rows: [user],
      } = await client.query(
        "UPDATE lapakserbada.users SET password=$2 WHERE email=$1 RETURNING id",
        [email, await passwordHash(password)],
      );
      if (user)
        await client.query(
          "DELETE FROM lapakserbada.sessions WHERE user_id=$1",
          [user.id],
        );
    }
    return { ok: true };
  }).catch(usernameConflict);
  if (!verified) fail(400, invalidCode);
  if (verified.session) {
    res.cookie("lsa_session", verified.session, {
      ...cookieOptions,
      maxAge: 7 * 86400000,
    });
  }
  res.json({ verified: true, ...(verified.user ? { user: verified.user } : {}) });
});

auth.post("/login", async (req, res) => {
  const email = emailOf(req.body?.email);
  const { password, token } = req.body || {};
  validatePassword(password);
  await limit("login-ip:" + req.ip, 30, 15);
  await turnstile(token, "login");
  await limit("login-email:" + email, 10, 15);
  const {
    rows: [user],
  } = await query(
    `SELECT u.id,u.name,u.username,u.email,u.role,u.password,u.totp_enabled,u.totp_secret,a.id AS avatar_id
    FROM lapakserbada.users u LEFT JOIN lapakserbada.profile_photos a ON a.owner=u.id WHERE u.email=$1`,
    [email],
  );
  const calculated = await passwordHash(
    password,
    user?.password.split(":")[0] || "00000000000000000000000000000000",
  );
  if (!user || !equal(user.password, calculated)) {
    const retryAfter = await recordFailedPassword("login:" + email + ":" + req.ip);
    throw Object.assign(
      new Error(`Email atau kata sandi salah. Tunggu ${retryAfter} detik sebelum mencoba lagi.`),
      { status: 401 },
    );
  }
  await clearFailedPassword("login:" + email + ":" + req.ip);
  if (user.totp_enabled) {
    return res.json({
      requires2fa: true,
      challengeToken: signChallenge2fa(user.id),
    });
  }
  const session = randomBytes(32).toString("base64url");
  await query(
    "INSERT INTO lapakserbada.sessions VALUES($1,$2,now()+interval '7 days')",
    [digest(session), user.id],
  );
  res.cookie("lsa_session", session, { ...cookieOptions, maxAge: 7 * 86400000 });
  res.json({
    user: {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      totp_enabled: Boolean(user.totp_enabled),
      avatar_id: user.avatar_id,
    },
  });
});

auth.post("/login-2fa", async (req, res) => {
  await limit("login-2fa-ip:" + req.ip, 20, 15);
  const { challengeToken, code } = req.body || {};
  const userId = verifyChallenge2fa(challengeToken);
  if (!userId) fail(401, "Sesi login telah kedaluwarsa. Silakan masuk ulang.");
  const {
    rows: [user],
  } = await query(
    `SELECT u.id,u.name,u.username,u.email,u.role,u.totp_enabled,u.totp_secret,a.id AS avatar_id
     FROM lapakserbada.users u LEFT JOIN lapakserbada.profile_photos a ON a.owner=u.id WHERE u.id=$1`,
    [userId],
  );
  if (!user || !user.totp_enabled || !verifyTotpCode(user.totp_secret, code))
    fail(401, "Kode Authenticator App tidak valid.");
  const session = randomBytes(32).toString("base64url");
  await query(
    "INSERT INTO lapakserbada.sessions VALUES($1,$2,now()+interval '7 days')",
    [digest(session), user.id],
  );
  res.cookie("lsa_session", session, { ...cookieOptions, maxAge: 7 * 86400000 });
  res.json({
    user: {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      totp_enabled: true,
      avatar_id: user.avatar_id,
    },
  });
});

auth.post("/2fa/setup", async (req, res) => {
  const user = await needUser(req);
  await limit("2fa-setup:" + user.id, 10, 15);
  const {
    rows: [current],
  } = await query(
    "SELECT totp_enabled FROM lapakserbada.users WHERE id=$1",
    [user.id],
  );
  if (current?.totp_enabled)
    fail(409, "Verifikasi 2 langkah sudah aktif pada akun ini.");
  const secret = generateTotpSecret();
  await query(
    "UPDATE lapakserbada.users SET totp_secret=$2, totp_enabled=false WHERE id=$1",
    [user.id, secret],
  );
  const otpauthUrl = `otpauth://totp/Lapak%20Serba%20Ada:${encodeURIComponent(user.email)}?secret=${secret}&issuer=Lapak%20Serba%20Ada&algorithm=SHA1&digits=6&period=30`;
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl, {
    width: 220,
    margin: 1,
    color: { dark: "#181014", light: "#ffffff" },
  });
  res.json({ secret, otpauthUrl, qrDataUrl });
});

auth.post("/2fa/enable", async (req, res) => {
  const user = await needUser(req);
  await limit("2fa-enable:" + user.id, 15, 15);
  const {
    rows: [account],
  } = await query(
    "SELECT totp_secret, totp_enabled FROM lapakserbada.users WHERE id=$1",
    [user.id],
  );
  if (!account?.totp_secret)
    fail(400, "Mulai pengaturan Authenticator App terlebih dahulu.");
  if (!verifyTotpCode(account.totp_secret, req.body?.code))
    fail(400, "Kode 6 digit Authenticator App tidak valid.");
  await query(
    "UPDATE lapakserbada.users SET totp_enabled=true WHERE id=$1",
    [user.id],
  );
  res.json({ ok: true, totp_enabled: true });
});

auth.post("/2fa/disable", async (req, res) => {
  const user = await needUser(req);
  await limit("2fa-disable:" + user.id, 10, 15);
  const { currentPassword, code } = req.body || {};
  validatePassword(currentPassword);
  const {
    rows: [account],
  } = await query(
    "SELECT password, totp_secret, totp_enabled FROM lapakserbada.users WHERE id=$1",
    [user.id],
  );
  if (
    !account ||
    !equal(
      account.password,
      await passwordHash(currentPassword, account.password.split(":")[0]),
    )
  )
    fail(403, "Kata sandi saat ini tidak cocok.");
  if (account.totp_enabled && !verifyTotpCode(account.totp_secret, code))
    fail(403, "Kode 6 digit Authenticator App tidak valid.");
  await query(
    "UPDATE lapakserbada.users SET totp_secret=NULL, totp_enabled=false WHERE id=$1",
    [user.id],
  );
  res.json({ ok: true, totp_enabled: false });
});

auth.get("/google", async (req, res) => {
  await limit("google-start:" + req.ip, 30, 15);
  if (!googleConfigured()) {
    return res.redirect(302, "/users/login?auth_error=google_unconfigured");
  }
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const next = safeOauthNext(req.query.next);
  const signed = signOauthState({
    state,
    verifier,
    next,
    exp: Date.now() + 10 * 60000,
  });
  res.cookie("lsa_oauth_state", signed, {
    ...cookieOptions,
    maxAge: 10 * 60000,
  });
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: googleRedirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

auth.get("/google/callback", async (req, res) => {
  res.clearCookie("lsa_oauth_state", cookieOptions);
  res.clearCookie("by_oauth_state", cookieOptions);
  await limit("google-cb:" + req.ip, 30, 15);
  if (!googleConfigured()) {
    return res.redirect(302, "/users/login?auth_error=google_unconfigured");
  }
  if (req.query.error) {
    return res.redirect(302, "/users/login?auth_error=google_cancelled");
  }
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const returnedState =
    typeof req.query.state === "string" ? req.query.state : "";
  const saved = verifyOauthState(
    readCookie(req, "lsa_oauth_state") || readCookie(req, "by_oauth_state"),
  );
  if (!code || !saved || !equal(returnedState, saved.state)) {
    return res.redirect(302, "/users/login?auth_error=google_state");
  }
  let profile;
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: googleRedirectUri(),
        grant_type: "authorization_code",
        code_verifier: saved.verifier,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData.access_token) {
      return res.redirect(302, "/users/login?auth_error=google_failed");
    }
    const infoRes = await fetch(
      "https://openidconnect.googleapis.com/v1/userinfo",
      {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
        signal: AbortSignal.timeout(10000),
      },
    );
    profile = await infoRes.json().catch(() => null);
    if (!infoRes.ok || !profile?.sub) {
      return res.redirect(302, "/users/login?auth_error=google_failed");
    }
  } catch {
    return res.redirect(302, "/users/login?auth_error=google_failed");
  }
  const email = emailOf(profile.email);
  const sub = clean(String(profile.sub), 120);
  if (!email || !sub || profile.email_verified !== true) {
    return res.redirect(302, "/users/login?auth_error=google_unverified");
  }
  const displayName =
    clean(profile.name, 80) ||
    clean(email.split("@")[0], 40) ||
    "Pengguna";

  const outcome = await transaction(async (client) => {
    let {
      rows: [user],
    } = await client.query(
      `SELECT id, name, username, email, role, totp_enabled, google_sub
       FROM lapakserbada.users WHERE google_sub=$1`,
      [sub],
    );
    if (!user) {
      const byEmail = await client.query(
        `SELECT id, name, username, email, role, totp_enabled, google_sub
         FROM lapakserbada.users WHERE email=$1`,
        [email],
      );
      if (byEmail.rows[0]) {
        user = byEmail.rows[0];
        if (!user.google_sub) {
          await client.query(
            "UPDATE lapakserbada.users SET google_sub=$2 WHERE id=$1",
            [user.id, sub],
          );
        } else if (user.google_sub !== sub) {
          return { error: "google_conflict" };
        }
      }
    }
    if (!user) {
      const id = randomUUID();
      const role =
        email === emailOf(process.env.ADMIN_EMAIL) ? "admin" : "customer";
      const baseHandle = (email.split("@")[0] || displayName || "user")
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "")
        .slice(0, 14);
      const prefix = baseHandle.length >= 3 ? baseHandle : "user";
      let username = prefix;
      for (let attempt = 0; attempt < 6; attempt++) {
        const candidate =
          attempt === 0
            ? prefix
            : `${prefix}_${randomBytes(3).toString("hex")}`.slice(0, 24);
        const exists = await client.query(
          "SELECT 1 FROM lapakserbada.users WHERE lower(username)=$1",
          [candidate],
        );
        if (!exists.rowCount) {
          username = candidate;
          break;
        }
        username = `user_${id.slice(0, 8)}`;
      }
      const randomPass = await passwordHash(randomBytes(32).toString("hex"));
      const {
        rows: [created],
      } = await client.query(
        `INSERT INTO lapakserbada.users(id, email, name, password, role, username, google_sub)
         VALUES($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, name, username, email, role, totp_enabled`,
        [id, email, displayName, randomPass, role, username, sub],
      );
      user = created;
    }
    if (user.totp_enabled) {
      return {
        requires2fa: true,
        challengeToken: signChallenge2fa(user.id),
        email: user.email,
      };
    }
    const session = randomBytes(32).toString("base64url");
    await client.query(
      "INSERT INTO lapakserbada.sessions VALUES($1, $2, now()+interval '7 days')",
      [digest(session), user.id],
    );
    return { session, next: safeOauthNext(saved.next) };
  });

  if (outcome.error) {
    return res.redirect(302, `/users/login?auth_error=${outcome.error}`);
  }
  if (outcome.requires2fa) {
    const params = new URLSearchParams({
      google_2fa: outcome.challengeToken,
      email: outcome.email,
    });
    if (saved.next && saved.next !== "/users") params.set("next", saved.next);
    return res.redirect(302, `/users/login?${params}`);
  }
  res.cookie("lsa_session", outcome.session, {
    ...cookieOptions,
    maxAge: 7 * 86400000,
  });
  return res.redirect(302, outcome.next || "/users");
});

auth.post("/logout", async (req, res) => {
  const token = sessionToken(req);
  if (token)
    await query("DELETE FROM lapakserbada.sessions WHERE digest=$1", [
      digest(token),
    ]);
  res
    .clearCookie("lsa_session", cookieOptions)
    .clearCookie("by_session", cookieOptions)
    .json({ user: null });
});
