import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { query } from "./db.js";

const derive = promisify(scrypt);
export const digest = (value) =>
  createHash("sha256").update(value).digest("hex");
export const otpDigest = (email, purpose, code) =>
  createHmac("sha256", process.env.AUTH_SECRET)
    .update(JSON.stringify([email, purpose, code]))
    .digest("hex");
export const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.length === b.length &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const clean = (value, max) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
export const emailOf = (input) => clean(input, 254).toLowerCase();
export const usernameOf = (input) => {
  const value = typeof input === "string" ? input.trim().toLowerCase() : "";
  return /^[a-z0-9_]{3,24}$/.test(value) ? value : "";
};

export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
export function checkWebhook(request, headerName, secret) {
  if (!secret) fail(503, "Webhook belum dikonfigurasi.");
  const parts = (request.get(headerName) || "")
    .split(",")
    .map((part) => part.trim());
  const stamp = parts.find((part) => /^t=\d{10}$/.test(part))?.slice(2);
  const signatures = parts.filter((part) => /^v1=[a-f0-9]{64}$/.test(part));
  if (
    !stamp ||
    !request.rawBody ||
    Math.abs(Date.now() / 1000 - Number(stamp)) > 300
  )
    fail(403, "Tanda tangan tidak valid.");
  const expected = createHmac("sha256", secret)
    .update(stamp + ".")
    .update(request.rawBody)
    .digest("hex");
  if (!signatures.some((signature) => equal(signature.slice(3), expected)))
    fail(403, "Tanda tangan tidak valid.");
}
export function validatePassword(password) {
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 128
  )
    fail(400, "Gunakan kata sandi 8 sampai 128 karakter.");
}
export function validateNewPassword(password) {
  validatePassword(password);
  if (
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password) ||
    !/[^A-Za-z0-9]/.test(password)
  )
    fail(
      400,
      "Kata sandi wajib minimal 8 karakter, mengandung huruf kecil, huruf besar, dan simbol.",
    );
}
export async function passwordHash(
  password,
  salt = randomBytes(16).toString("hex"),
) {
  return salt + ":" + (await derive(password, salt, 64)).toString("hex");
}
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function generateTotpSecret(byteLength = 20) {
  const buf = randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function decodeBase32(input) {
  const cleanStr = String(input || "")
    .toUpperCase()
    .replace(/=+$/, "")
    .replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of cleanStr) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
function totpAt(key, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(bin % 1000000).padStart(6, "0");
}
export function verifyTotpCode(secret, code) {
  if (!secret || !/^\d{6}$/.test(String(code || ""))) return false;
  const key = decodeBase32(secret);
  if (!key || !key.length) return false;
  const step = Math.floor(Date.now() / 30000);
  const candidate = String(code);
  for (const delta of [-1, 0, 1]) {
    if (equal(totpAt(key, step + delta), candidate)) return true;
  }
  return false;
}
export function signChallenge2fa(userId) {
  const exp = Date.now() + 5 * 60000;
  const payload = Buffer.from(JSON.stringify({ uid: userId, exp })).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}
export function verifyChallenge2fa(token) {
  if (typeof token !== "string") return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", process.env.AUTH_SECRET).update(payload).digest("base64url");
  if (!equal(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!parsed?.uid || typeof parsed.exp !== "number" || parsed.exp < Date.now()) return null;
    return parsed.uid;
  } catch {
    return null;
  }
}

export function sessionToken(request) {
  const cookie = request.headers.cookie || "";
  return (
    /(?:^|;\s*)lsa_session=([\w-]{43})(?:;|$)/.exec(cookie)?.[1] ||
    /(?:^|;\s*)by_session=([\w-]{43})(?:;|$)/.exec(cookie)?.[1]
  );
}
export const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
};
export async function sessionUser(request) {
  const token = sessionToken(request);
  if (!token) return null;
  const { rows } = await query(
    `SELECT u.id,u.name,u.username,u.email,u.role,u.totp_enabled,a.id AS avatar_id FROM lapakserbada.sessions s
    JOIN lapakserbada.users u ON u.id=s.user_id LEFT JOIN lapakserbada.profile_photos a ON a.owner=u.id
    WHERE s.digest=$1 AND s.expires_at>now()`,
    [digest(token)],
  );
  return rows[0] || null;
}
export async function needUser(request, role) {
  const user = await sessionUser(request);
  if (!user) fail(401, "Masuk untuk melanjutkan.");
  if (role && user.role !== role) fail(403, "Akses tidak tersedia.");
  return user;
}
export async function limit(key, max, minutes) {
  const { rows } = await query(
    `INSERT INTO lapakserbada.limits VALUES ($1,1,now()+make_interval(mins=>$2))
    ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN limits.expires_at<=now() THEN 1 ELSE limits.hits+1 END,
    expires_at=CASE WHEN limits.expires_at<=now() THEN excluded.expires_at ELSE limits.expires_at END
    RETURNING hits`,
    [digest(key), minutes],
  );
  if (rows[0].hits > max)
    fail(429, "Terlalu banyak percobaan. Coba lagi nanti.");
}
export async function turnstile(token, action) {
  if (!process.env.TURNSTILE_SECRET_KEY)
    fail(503, "Verifikasi keamanan akun belum dikonfigurasi.");
  if (typeof token !== "string" || token.length < 1 || token.length > 2048)
    fail(400, "Selesaikan verifikasi keamanan.");
  const response = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    {
      method: "POST",
      body: new URLSearchParams({
        secret: process.env.TURNSTILE_SECRET_KEY,
        response: token,
      }),
      signal: AbortSignal.timeout(8000),
    },
  );
  const result = await response.json();
  if (
    !result.success ||
    result.action !== action ||
    result.hostname !== new URL(process.env.PUBLIC_ORIGIN).hostname
  )
    fail(400, "Verifikasi keamanan gagal. Coba lagi.");
}
