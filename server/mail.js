const { BREVO_API_KEY, BREVO_SENDER_EMAIL, OTP_SENDER_EMAIL } = process.env;
const otpSender = OTP_SENDER_EMAIL || "otp@lapakserbada.com";

export const mailConfigured = Boolean(BREVO_API_KEY && (otpSender || BREVO_SENDER_EMAIL));

export async function sendAccountCode(email, purpose, code) {
  if (!mailConfigured) throw new Error("Layanan email akun belum dikonfigurasi.");

  const subject =
    purpose === "register"
      ? "Verifikasi akun Lapak Serba Ada"
      : "Atur ulang kata sandi Lapak Serba Ada";

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": BREVO_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      sender: { name: "Lapak Serba Ada", email: otpSender },
      to: [{ email }],
      subject,
      textContent: `Kode Lapak Serba Ada: ${code}. Berlaku 10 menit. Jangan bagikan kode ini.`,
    }),
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) throw new Error(`Brevo mengembalikan HTTP ${response.status}.`);
}
