import "./views.css";
import React, { useEffect, useRef, useState } from "react";
import { api } from "./client-api.js";
import {
  refillSandboxWallet,
  sandboxProducts,
  sandboxRecipients,
  sandboxWallet,
  simulatePpob,
} from "./ppob-sandbox.js";
import { formatMoney } from "./product-view.js";
import { navigate } from "./router.js";

function FormModal({ title, onClose, wide = false, children }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="address-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className={`address-modal-dialog${wide ? " modal-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="address-modal-head">
          <h3>{title}</h3>
          <button
            type="button"
            className="icon-button"
            aria-label="Tutup popup"
            onClick={onClose}
          >
            <span className="icon icon-close" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const moneyLabels = {
  wallet_topup: "Isi saldo",
  wallet_order_payment: "Pembayaran pesanan",
  wallet_order_refund: "Pengembalian pesanan",
  seller_proceeds: "Hasil penjualan",
  platform_fee: "Biaya layanan 5%",
  platform_voucher: "Voucher platform",
  affiliate_commission: "Komisi affiliate",
  withdrawal_hold: "Dana penarikan ditahan",
  withdrawal_paid: "Transfer penarikan selesai",
  withdrawal_rejected: "Saldo penarikan dikembalikan",
  ppob_hold: "Pembayaran produk digital",
  ppob_refund: "Pengembalian produk digital",
};
const topupStatus = {
  pending: "Menunggu pembayaran",
  paid: "Berhasil",
  expired: "Kedaluwarsa",
  cancelled: "Dibatalkan",
  failed: "Gagal",
  review: "Dalam peninjauan",
};
const withdrawalStatus = {
  requested: "Menunggu admin",
  processing: "Sedang diproses",
  paid: "Transfer tercatat",
  rejected: "Ditolak / Dibatalkan",
};
const bankList = [
  "BCA",
  "Mandiri",
  "BRI",
  "BNI",
  "BSI",
  "CIMB Niaga",
  "Permata",
  "Danamon",
  "SeaBank",
  "Bank Jago",
  "Lainnya",
];
const dateLabel = (value) =>
  new Date(value).toLocaleString("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  });

function WithdrawalForm({
  source,
  balance,
  bankAccounts = [],
  totpEnabled = false,
  onSaved,
}) {
  const minAmount = source === "platform" ? 1 : 10000;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [amount, setAmount] = useState("");
  const [selectedBankId, setSelectedBankId] = useState(
    bankAccounts[0]?.id || "new",
  );
  const [bank, setBank] = useState(bankAccounts[0]?.bank || "BCA");
  const [otherBank, setOtherBank] = useState("");
  const [name, setName] = useState(bankAccounts[0]?.account_name || "");
  const [number, setNumber] = useState(bankAccounts[0]?.account_number || "");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [saveBank, setSaveBank] = useState(true);
  const request = useRef(null);

  function selectSavedBank(id) {
    setSelectedBankId(id);
    if (id === "new") {
      setBank("BCA");
      setOtherBank("");
      setName("");
      setNumber("");
      return;
    }
    const found = bankAccounts.find((b) => b.id === id);
    if (found) {
      if (bankList.includes(found.bank)) {
        setBank(found.bank);
        setOtherBank("");
      } else {
        setBank("Lainnya");
        setOtherBank(found.bank);
      }
      setName(found.account_name);
      setNumber(found.account_number);
    }
  }

  async function deleteSavedBank(id) {
    setBusy(true);
    try {
      await fetch(`/api/wallet/bank-accounts/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      await onSaved();
      if (selectedBankId === id) selectSavedBank("new");
    } catch {}
    setBusy(false);
  }

  async function submit(event) {
    event.preventDefault();
    const cleanedNumber = String(number || "").replaceAll(" ", "").trim();
    const numAmount = Number(amount);
    const finalBank = bank === "Lainnya" ? otherBank.trim() : bank;
    if (
      !Number.isSafeInteger(numAmount) ||
      numAmount < minAmount ||
      numAmount > Math.min(balance, 100000000)
    ) {
      setMessage(
        `Masukkan nominal antara ${formatMoney(minAmount)} dan ${formatMoney(Math.min(balance, 100000000))}.`,
      );
      return;
    }
    if (finalBank.length < 2) {
      setMessage("Pilih atau tuliskan nama bank.");
      return;
    }
    if (name.trim().length < 2) {
      setMessage("Nama pemilik rekening minimal 2 karakter.");
      return;
    }
    if (!/^\d{6,20}$/.test(cleanedNumber)) {
      setMessage("Nomor rekening harus terdiri dari 6 sampai 20 angka.");
      return;
    }
    if (password.length < 8) {
      setMessage("Masukkan kata sandi akun untuk konfirmasi.");
      return;
    }
    if (totpEnabled && !/^\d{6}$/.test(totpCode.trim())) {
      setMessage("Masukkan kode 6 digit Authenticator App.");
      return;
    }
    if (
      !window.confirm(
        `Konfirmasi penarikan ${formatMoney(numAmount)} ke ${finalBank} ${cleanedNumber} a.n. ${name.trim()}?`,
      )
    )
      return;
    const data = {
      bank: finalBank,
      name: name.trim(),
      number: cleanedNumber,
      amount: numAmount,
      source,
      saveBank: selectedBankId === "new" && saveBank,
    };
    const signature = JSON.stringify(data);
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    setBusy(true);
    setMessage("");
    try {
      await api("/wallet/withdrawals", {
        ...data,
        password,
        ...(totpEnabled ? { totpCode: totpCode.trim() } : {}),
        id: request.current.id,
      });
      request.current = null;
      setAmount("");
      setPassword("");
      setTotpCode("");
      setMessage("Penarikan diajukan. Dana ditahan hingga transfer diproses.");
      await onSaved();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="commerce-form" onSubmit={submit}>
      {bankAccounts.length > 0 && source === "user" && (
        <div className="saved-banks-list">
          <span className="courier-picker-label">Rekening tersimpan</span>
          {bankAccounts.map((acc) => (
            <div key={acc.id} className="saved-bank-row">
              <label className="courier-card">
                <input
                  type="radio"
                  name="saved-bank"
                  checked={selectedBankId === acc.id}
                  onChange={() => selectSavedBank(acc.id)}
                />
                <div className="courier-card-info">
                  <strong>
                    {acc.bank} · {acc.account_number}
                  </strong>
                  <small>{acc.account_name}</small>
                </div>
              </label>
              <button
                type="button"
                className="text-action"
                disabled={busy}
                onClick={() => deleteSavedBank(acc.id)}
              >
                Hapus
              </button>
            </div>
          ))}
          <label className="courier-card">
            <input
              type="radio"
              name="saved-bank"
              checked={selectedBankId === "new"}
              onChange={() => selectSavedBank("new")}
            />
            <strong>Gunakan rekening baru</strong>
          </label>
        </div>
      )}
      <div className="withdraw-amount-row">
        <label>
          Nominal (Rp)
          <input
            name="amount"
            required
            type="number"
            step="1"
            min={minAmount}
            max={Math.min(balance, 100000000)}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="button button-outline"
          disabled={balance < minAmount || busy}
          onClick={() => setAmount(String(Math.min(balance, 100000000)))}
        >
          Tarik semua
        </button>
      </div>
      <small className="commerce-muted">
        Min. {formatMoney(minAmount)} · Biaya admin Rp0 · Estimasi proses 1–2
        hari kerja.
      </small>
      {(selectedBankId === "new" || source === "platform") && (
        <>
          <label>
            Bank tujuan
            <select value={bank} onChange={(e) => setBank(e.target.value)}>
              {bankList.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          {bank === "Lainnya" && (
            <label>
              Nama bank
              <input
                value={otherBank}
                required
                minLength={2}
                maxLength={50}
                onChange={(e) => setOtherBank(e.target.value)}
              />
            </label>
          )}
          <label>
            Nama pemilik rekening
            <input
              value={name}
              required
              minLength={2}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Nomor rekening
            <input
              value={number}
              required
              inputMode="numeric"
              minLength={6}
              maxLength={26}
              onChange={(e) => setNumber(e.target.value)}
            />
          </label>
          {source === "user" && (
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={saveBank}
                onChange={(e) => setSaveBank(e.target.checked)}
              />{" "}
              Simpan rekening ini untuk penarikan berikutnya
            </label>
          )}
        </>
      )}
      <label className="password-field">
        Kata sandi akun
        <div className="password-input-wrap">
          <input
            type={showPw ? "text" : "password"}
            required
            minLength={8}
            maxLength={128}
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            type="button"
            className="password-toggle-icon"
            aria-pressed={showPw}
            aria-label={showPw ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
            onClick={() => setShowPw((v) => !v)}
          >
            <svg
              className="eye-toggle-svg"
              data-visible={showPw}
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
              <path className="eye-slash" d="M3 3l18 18" />
            </svg>
          </button>
        </div>
        <small className="commerce-muted">
          <a href="/users/recover">Lupa kata sandi?</a>
        </small>
      </label>
      {totpEnabled && (
        <label>
          Kode Authenticator App (6 digit)
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            placeholder="000000"
            value={totpCode}
            onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
        </label>
      )}
      <button
        className="button button-primary"
        disabled={busy || balance < minAmount}
      >
        Ajukan penarikan
      </button>
      <p className="commerce-message" role="status">
        {message}
      </p>
    </form>
  );
}

const topupPresets = [20000, 50000, 100000, 250000, 500000];

export function WalletPanel({
  platform = false,
  totpEnabled = false,
  refreshQueue,
}) {
  const [wallet, setWallet] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [action, setAction] = useState("");
  const [tab, setTab] = useState("movements");
  const [kindFilter, setKindFilter] = useState("");
  const [extraMovements, setExtraMovements] = useState([]);
  const [topupAmount, setTopupAmount] = useState("");
  const [nextReturn, setNextReturn] = useState("");
  const [topupJustPaid, setTopupJustPaid] = useState(false);
  const [busy, setBusy] = useState(false);
  const topup = useRef(null);

  const load = (kind = kindFilter) =>
    api(
      "/wallet?" +
        new URLSearchParams({
          ...(platform ? { source: "platform" } : {}),
          ...(kind ? { kind } : {}),
        }),
    ).then((data) => {
      setWallet(data);
      setExtraMovements([]);
      return data;
    });
  const refresh = async () => {
    await load();
    await refreshQueue?.();
  };
  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [platform, kindFilter]);

  useEffect(() => {
    if (platform) return;
    const params = new URLSearchParams(location.search);
    const amt = Number(params.get("amount"));
    const next = params.get("next");
    if (amt >= 10000) {
      setTopupAmount(String(Math.min(2000000, Math.ceil(amt))));
      setAction("topup");
    }
    if (next && next.startsWith("/")) {
      sessionStorage.setItem("lsa-wallet-next", next);
      setNextReturn(next);
    } else {
      const savedNext = sessionStorage.getItem("lsa-wallet-next");
      if (savedNext) setNextReturn(savedNext);
    }
  }, [platform]);

  async function check(id, isReturn = false) {
    setBusy(true);
    setMessage("");
    try {
      const result = await api(`/wallet/topups/${id}/check`, {});
      await load();
      setMessage(topupStatus[result.status] || "Status isi saldo diperbarui.");
      if (result.status === "paid") setTopupJustPaid(true);
      if (isReturn) {
        const url = new URL(location.href);
        url.searchParams.delete("topup");
        url.searchParams.delete("order_id");
        history.replaceState(null, "", url.pathname + url.search);
      }
      return result.status;
    } catch (err) {
      setMessage(err.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (platform) return;
    const params = new URLSearchParams(location.search);
    const order =
      params.get("topup") ||
      /^wallet-([a-f0-9-]{36})$/i.exec(params.get("order_id") || "")?.[1];
    if (!order) return;
    let cancelled = false;
    let tries = 0;
    const poll = async () => {
      const st = await check(order, tries === 0);
      if (!cancelled && st === "pending" && tries++ < 12) {
        setTimeout(poll, 5000);
      }
    };
    poll();
    return () => {
      cancelled = true;
    };
  }, [platform]);

  async function createTopup(event) {
    event.preventDefault();
    const amount = Number(topupAmount);
    if (topup.current?.amount !== amount)
      topup.current = { amount, id: crypto.randomUUID() };
    setBusy(true);
    setMessage("");
    try {
      const created = await api("/wallet/topups", topup.current);
      topup.current = null;
      if (created.url) location.assign(created.url);
      else {
        await load();
        setTab("topups");
        setMessage("Isi saldo tercatat. Periksa riwayat untuk melanjutkan.");
      }
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancelTopup(id) {
    setBusy(true);
    try {
      await api(`/wallet/topups/${id}/cancel`, {});
      await load();
      setMessage("Permintaan isi saldo dibatalkan.");
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancelWithdrawal(id) {
    if (!window.confirm("Batalkan penarikan ini? Saldo akan kembali tersedia."))
      return;
    setBusy(true);
    try {
      await api(`/wallet/withdrawals/${id}/cancel`, {});
      await refresh();
      setMessage("Penarikan dibatalkan dan saldo kembali tersedia.");
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadMoreMovements() {
    if (!wallet) return;
    setBusy(true);
    try {
      const offset = wallet.movements.length + extraMovements.length;
      const more = await api(
        "/wallet?" +
          new URLSearchParams({
            offset: String(offset),
            ...(platform ? { source: "platform" } : {}),
            ...(kindFilter ? { kind: kindFilter } : {}),
          }),
      );
      setExtraMovements((prev) => [...prev, ...more.movements]);
      setWallet((prev) => ({
        ...prev,
        hasMoreMovements: more.hasMoreMovements,
      }));
    } catch {}
    setBusy(false);
  }

  if (!wallet)
    return (
      <section className="account-card commerce-panel">
        <p role="status">{error || "Wallet sedang dimuat."}</p>
      </section>
    );

  const allMovements = [...wallet.movements, ...extraMovements];
  const pendingTopupCount = wallet.topups.filter((t) => t.status === "pending").length;
  const pendingWithdrawCount = wallet.withdrawals.filter((w) =>
    ["requested", "processing"].includes(w.status),
  ).length;

  return (
    <div className="commerce-stack">
      <section className="account-card wallet-summary">
        <div>
          <p>{platform ? "Pendapatan platform tersedia" : "Saldo tersedia"}</p>
          <h2>{formatMoney(wallet.balance)}</h2>
          {!platform && (
            <small className="commerce-muted">
              Dapat dipakai belanja marketplace, Pulsa &amp; Tagihan, atau
              ditarik ke rekening bank.
            </small>
          )}
          <div className="wallet-held-badges">
            {Number(wallet.held) > 0 && (
              <small>
                Escrow penjualan:{" "}
                <strong>{formatMoney(wallet.held)}</strong> (cair otomatis 72
                jam setelah paket diterima ·{" "}
                <a href="/users/store?tab=orders">Lihat pesanan</a>)
              </small>
            )}
            {Number(wallet.disputed) > 0 && (
              <small>
                Penjualan dalam peninjauan komplain:{" "}
                <strong>{formatMoney(wallet.disputed)}</strong>
              </small>
            )}
            {Number(wallet.pendingWithdrawals) > 0 && (
              <small>
                Sedang ditarik:{" "}
                <strong>{formatMoney(wallet.pendingWithdrawals)}</strong>
              </small>
            )}
            {Number(wallet.pendingPpob) > 0 && (
              <small>
                Transaksi digital diproses:{" "}
                <strong>{formatMoney(wallet.pendingPpob)}</strong>
              </small>
            )}
          </div>
        </div>
        <div className="commerce-actions">
          {!platform && (
            <button
              className="button button-primary"
              type="button"
              disabled={!wallet.topupReady}
              title={
                !wallet.topupReady
                  ? "Isi saldo sedang tidak tersedia sementara"
                  : undefined
              }
              onClick={() => setAction(action === "topup" ? "" : "topup")}
            >
              Isi saldo
            </button>
          )}
          <button
            className="button button-outline"
            type="button"
            disabled={wallet.balance < (platform ? 1 : 10000)}
            onClick={() => setAction(action === "withdraw" ? "" : "withdraw")}
          >
            Tarik saldo
          </button>
        </div>
      </section>

      {topupJustPaid && nextReturn && (
        <div className="order-action-banner" role="status">
          <p>
            <strong>Isi saldo berhasil!</strong> Lanjutkan transaksi kamu
            sebelumnya.
          </p>
          <div className="account-actions">
            <a
              className="button button-primary"
              href={nextReturn}
              onClick={() => sessionStorage.removeItem("lsa-wallet-next")}
            >
              Lanjutkan transaksi
            </a>
          </div>
        </div>
      )}

      {!platform && !wallet.topupReady && (
        <p className="commerce-muted">
          Isi saldo Midtrans sedang tidak tersedia sementara.
        </p>
      )}

      {action === "topup" && (
        <FormModal title="Isi saldo dengan Midtrans" onClose={() => setAction("")}>
          <div className="variant-chips" style={{ marginBottom: 12 }}>
            {topupPresets.map((preset) => (
              <button
                key={preset}
                type="button"
                className="variant-chip"
                aria-checked={Number(topupAmount) === preset}
                onClick={() => setTopupAmount(String(preset))}
              >
                {formatMoney(preset)}
              </button>
            ))}
          </div>
          <form className="account-form" onSubmit={createTopup}>
            <label>
              Nominal (Rp)
              <input
                name="amount"
                type="number"
                required
                min="10000"
                max="2000000"
                placeholder="50000"
                value={topupAmount}
                onChange={(e) => setTopupAmount(e.target.value)}
              />
            </label>
            <small className="commerce-muted">
              Min. Rp10.000 · Maks. Rp2.000.000 · Biaya admin Rp0 · Tersedia VA,
              QRIS, e-Wallet &amp; gerai retail via Midtrans.
            </small>
            <div className="topup-logos-row" aria-hidden="true">
              {["other_qris", "gopay", "shopeepay", "bca_va", "bni_va", "bri_va", "echannel"].map((logoId) => (
                <span key={logoId} className="payment-logo-badge topup-logo-sm">
                  <img
                    className="payment-logo-img"
                    src={`/payments/${logoId}.svg?v=20261214`}
                    alt=""
                    width="52"
                    height="24"
                    loading="lazy"
                    decoding="async"
                  />
                </span>
              ))}
            </div>
            <div className="commerce-actions">
              <button className="button button-primary" disabled={busy}>
                Lanjutkan pembayaran
              </button>
              <button
                type="button"
                className="button button-outline"
                onClick={() => setAction("")}
              >
                Batal
              </button>
            </div>
          </form>
        </FormModal>
      )}

      {action === "withdraw" && (
        <FormModal
          title={platform ? "Tarik pendapatan platform" : "Tarik saldo Wallet"}
          onClose={() => setAction("")}
        >
          <WithdrawalForm
            source={platform ? "platform" : "user"}
            balance={wallet.balance}
            bankAccounts={wallet.bankAccounts || []}
            totpEnabled={totpEnabled}
            onSaved={async () => {
              await refresh();
              setAction("");
            }}
          />
        </FormModal>
      )}

      <p className="commerce-message" role="status">
        {message}
      </p>

      <nav className="commerce-tabs" aria-label="Riwayat Wallet">
        <button
          type="button"
          className="text-action"
          aria-current={tab === "movements" ? "page" : undefined}
          onClick={() => setTab("movements")}
        >
          Mutasi
        </button>
        {!platform && (
          <button
            type="button"
            className="text-action"
            aria-current={tab === "topups" ? "page" : undefined}
            onClick={() => setTab("topups")}
          >
            Isi Saldo {pendingTopupCount > 0 ? `(${pendingTopupCount})` : ""}
          </button>
        )}
        <button
          type="button"
          className="text-action"
          aria-current={tab === "withdrawals" ? "page" : undefined}
          onClick={() => setTab("withdrawals")}
        >
          Penarikan {pendingWithdrawCount > 0 ? `(${pendingWithdrawCount})` : ""}
        </button>
      </nav>

      {tab === "topups" && !platform && (
        <section className="account-card commerce-panel">
          <h3>Riwayat isi saldo</h3>
          {wallet.topups.length === 0 ? (
            <p className="commerce-muted">Belum ada riwayat isi saldo.</p>
          ) : (
            wallet.topups.map((entry) => {
              const deadline = new Date(
                Date.parse(entry.created_at) + 15 * 60000,
              ).toLocaleTimeString("id-ID", {
                hour: "2-digit",
                minute: "2-digit",
              });
              return (
                <div className="commerce-record" key={entry.id}>
                  <div>
                    <strong>{formatMoney(entry.amount)}</strong>
                    <small>
                      {topupStatus[entry.status]} ·{" "}
                      {dateLabel(entry.created_at)}
                      {entry.status === "pending"
                        ? ` · Bayar sebelum ${deadline}`
                        : ""}
                    </small>
                  </div>
                  {entry.status === "pending" && (
                    <div className="commerce-actions">
                      {entry.payment_url && (
                        <a
                          className="text-action"
                          href={entry.payment_url}
                          target="_self"
                        >
                          Bayar
                        </a>
                      )}
                      <button
                        className="text-action"
                        type="button"
                        disabled={busy}
                        onClick={() => check(entry.id)}
                      >
                        Cek status
                      </button>
                      <button
                        className="text-action"
                        type="button"
                        disabled={busy}
                        onClick={() => cancelTopup(entry.id)}
                      >
                        Batalkan
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </section>
      )}

      {tab === "withdrawals" && (
        <section className="account-card commerce-panel">
          <h3>Riwayat penarikan</h3>
          {wallet.withdrawals.length === 0 ? (
            <p className="commerce-muted">Belum ada pengajuan penarikan.</p>
          ) : (
            wallet.withdrawals.map((entry) => (
              <div className="commerce-record" key={entry.id}>
                <div>
                  <strong>
                    {entry.bank} · ****{entry.last_digits}
                  </strong>
                  <small>
                    {withdrawalStatus[entry.status]} ·{" "}
                    {dateLabel(entry.created_at)}
                  </small>
                  {entry.reference && (
                    <small>
                      {entry.status === "rejected"
                        ? "Alasan: "
                        : "No. Referensi: "}
                      {entry.reference}
                    </small>
                  )}
                </div>
                <div className="commerce-actions">
                  <strong>{formatMoney(entry.amount)}</strong>
                  {entry.status === "requested" && (
                    <button
                      type="button"
                      className="text-action"
                      disabled={busy}
                      onClick={() => cancelWithdrawal(entry.id)}
                    >
                      Batalkan
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </section>
      )}

      {tab === "movements" && (
        <section className="account-card commerce-panel">
          <div className="address-heading">
            <h3>Riwayat mutasi</h3>
            <select
              aria-label="Filter jenis mutasi"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
            >
              <option value="">Semua mutasi</option>
              {Object.entries(moneyLabels).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {allMovements.length ? (
            <>
              {allMovements.map((entry, index) => (
                <div
                  className="commerce-record"
                  key={`${entry.reference}:${entry.kind}:${index}`}
                >
                  <div>
                    <strong>
                      {moneyLabels[entry.kind] || "Mutasi Wallet"}
                    </strong>
                    <small>
                      {dateLabel(entry.created_at)} · Ref #
                      {String(entry.reference || "").slice(0, 8)}
                    </small>
                  </div>
                  <strong className={entry.amount > 0 ? "wallet-credit" : ""}>
                    {entry.amount > 0 ? "+" : "−"}
                    {formatMoney(Math.abs(entry.amount))}
                  </strong>
                </div>
              ))}
              {wallet.hasMoreMovements && (
                <button
                  type="button"
                  className="button button-outline"
                  disabled={busy}
                  onClick={loadMoreMovements}
                >
                  Muat lebih banyak
                </button>
              )}
            </>
          ) : (
            <p className="commerce-muted">Belum ada transaksi.</p>
          )}
        </section>
      )}
    </div>
  );
}

export function WalletAdmin({ userId }) {
  const [rows, setRows] = useState(null);
  const [statusFilter, setStatusFilter] = useState("pending");
  const [queryText, setQueryText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [activeRow, setActiveRow] = useState(null);
  const load = () =>
    api("/wallet/admin/withdrawals").then(({ withdrawals }) =>
      setRows(withdrawals),
    );
  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  async function decide(row, status, reference = "") {
    if (status === "paid" || status === "rejected") {
      const label =
        status === "paid"
          ? `Catat transfer ${formatMoney(row.amount)} ke ${row.bank} ${row.account_number} berhasil?`
          : `Tolak penarikan ${formatMoney(row.amount)} dan kembalikan saldo ke ${row.requester}?`;
      if (!window.confirm(label)) return;
    }
    setBusy(true);
    setMessage("");
    try {
      await api(`/wallet/admin/withdrawals/${row.id}`, { status, reference });
      await load();
      setMessage("Status penarikan diperbarui.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  const term = queryText.trim().toLowerCase();
  const filteredRows = (rows || []).filter((row) => {
    const matchesStatus =
      statusFilter === "all"
        ? true
        : statusFilter === "pending"
          ? ["requested", "processing"].includes(row.status)
          : row.status === statusFilter;
    const matchesQuery =
      !term ||
      [row.requester, row.requester_email, row.bank, row.account_name]
        .filter(Boolean)
        .some((v) => v.toLowerCase().includes(term));
    return matchesStatus && matchesQuery;
  });

  return (
    <>
      <WalletPanel platform refreshQueue={load} />
      <section className="account-card commerce-panel">
        <div className="address-heading">
          <h3>Penarikan manual</h3>
          <input
            type="search"
            placeholder="Cari nama, bank..."
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
          />
        </div>
        <div className="review-chips">
          {[
            ["pending", "Menunggu / Diproses"],
            ["paid", "Selesai"],
            ["rejected", "Ditolak"],
            ["all", "Semua"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="category-chip"
              aria-pressed={statusFilter === key}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="commerce-message" role="status">
          {message}
        </p>
        {filteredRows.length === 0 && (
          <p className="commerce-muted">Tidak ada pengajuan di filter ini.</p>
        )}
        {filteredRows.map((row) => (
          <article className="commerce-record withdrawal-record" key={row.id}>
            <div>
              <strong>
                {row.requester} · {formatMoney(row.amount)}
              </strong>
              <p>
                {row.source === "platform"
                  ? "Pendapatan platform"
                  : "Saldo pengguna"}{" "}
                · {withdrawalStatus[row.status]} · {dateLabel(row.created_at)}
              </p>
              <small>
                {row.bank} · {row.account_number} · {row.account_name}{" "}
                {["requested", "processing"].includes(row.status) && (
                  <button
                    type="button"
                    className="text-action"
                    onClick={() => {
                      navigator.clipboard
                        ?.writeText(row.account_number)
                        .catch(() => {});
                      setCopiedId(row.id);
                      setTimeout(() => setCopiedId(""), 2000);
                    }}
                  >
                    {copiedId === row.id ? "Tersalin" : "Salin rek"}
                  </button>
                )}
              </small>
              {row.status === "processing" && row.processor_name && (
                <small>Diproses oleh: {row.processor_name}</small>
              )}
              {row.reference && <small>Ref/Alasan: {row.reference}</small>}
            </div>
            {row.status === "requested" && (
              <button
                className="button button-outline"
                type="button"
                disabled={busy}
                onClick={() => decide(row, "processing")}
              >
                Ambil pengajuan
              </button>
            )}
            {row.status === "processing" && row.processed_by === userId && (
              <div className="commerce-actions">
                <button
                  type="button"
                  className="button button-primary button-sm"
                  disabled={busy}
                  onClick={() => setActiveRow(row)}
                >
                  Proses transfer
                </button>
                <button
                  className="text-action"
                  type="button"
                  disabled={busy}
                  onClick={() => decide(row, "release")}
                >
                  Lepas
                </button>
              </div>
            )}
          </article>
        ))}
        {activeRow && (
          <FormModal
            title={`Proses penarikan · ${activeRow.requester}`}
            onClose={() => setActiveRow(null)}
          >
            <p className="commerce-muted" style={{ marginTop: 0 }}>
              {formatMoney(activeRow.amount)} · {activeRow.bank} ·{" "}
              {activeRow.account_number} ({activeRow.account_name})
            </p>
            <form
              className="account-form"
              onSubmit={async (event) => {
                event.preventDefault();
                const status = event.nativeEvent.submitter.value;
                const ref = new FormData(event.currentTarget).get("reference");
                await decide(activeRow, status, ref);
                setActiveRow(null);
              }}
            >
              <label>
                Referensi transfer atau alasan penolakan
                <input
                  name="reference"
                  required
                  minLength="3"
                  maxLength="100"
                  placeholder="Nomor referensi transfer atau alasan ditolak"
                />
              </label>
              <div className="commerce-actions">
                <button
                  className="button button-primary"
                  value="paid"
                  disabled={busy}
                >
                  Catat transfer berhasil
                </button>
                <button
                  className="button button-outline"
                  value="rejected"
                  disabled={busy}
                >
                  Tolak &amp; kembalikan saldo
                </button>
              </div>
            </form>
          </FormModal>
        )}
      </section>
    </>
  );
}

export function AffiliatePanel() {
  const [affiliate, setAffiliate] = useState(null);
  const [catalog, setCatalog] = useState([]);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const loadLinks = () =>
    api("/merchandising/affiliate/links").then(setAffiliate);
  const loadCatalog = (q = catalogQuery) =>
    api(
      "/merchandising/affiliate/catalog" +
        (q.trim() ? "?q=" + encodeURIComponent(q.trim()) : ""),
    ).then(({ products }) => setCatalog(products || []));

  useEffect(() => {
    loadLinks().catch((error) => setMessage(error.message));
    loadCatalog("").catch(() => {});
  }, []);

  async function createLink(productId) {
    setBusy(true);
    setMessage("");
    try {
      await api("/merchandising/affiliate/links", { product: productId });
      await loadLinks();
      setMessage("Tautan affiliate dibuat.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  const totalClicks = (affiliate?.links || []).reduce(
    (sum, l) => sum + Number(l.clicks || 0),
    0,
  );

  return (
    <div className="commerce-stack">
      <section className="account-card commerce-panel">
        <div className="commerce-heading">
          <div>
            <h2>Program Affiliate</h2>
            <p className="commerce-muted">
              Bagikan tautan produk dan dapatkan komisi 3% dari harga barang
              setelah pesanan pembeli selesai. Berlaku 7 hari untuk produk yang
              sama (tidak berlaku untuk pembelian sendiri).
            </p>
          </div>
          <a className="button button-outline" href="/users/wallet">
            Buka Wallet
          </a>
        </div>
        <div className="seller-metrics">
          <article>
            <small>Komisi cair</small>
            <strong>
              {affiliate ? formatMoney(affiliate.earned) : "Rp0"}
            </strong>
          </article>
          <article>
            <small>Komisi tertahan</small>
            <strong>
              {affiliate ? formatMoney(affiliate.pending || 0) : "Rp0"}
            </strong>
          </article>
          <article>
            <small>Klik 7 hari</small>
            <strong>{totalClicks}</strong>
          </article>
          <article>
            <small>Pesanan aktif</small>
            <strong>{affiliate?.orders || 0}</strong>
          </article>
        </div>
        <p className="commerce-message" role="status">
          {message}
        </p>
      </section>

      <section className="account-card commerce-panel">
        <h3>Tautan produk saya</h3>
        {affiliate?.links.map((link) => {
          const url =
            location.origin + `/product/${link.product_id}?ref=${link.id}`;
          const estCommission = Math.floor((Number(link.price || 0) * 3) / 100);
          const waText = encodeURIComponent(
            `Cek ${link.name} di Lapak Serba Ada: ${url}`,
          );
          return (
            <div className="commerce-record" key={link.id}>
              <div className="checkout-item-left">
                <img
                  className="checkout-thumb"
                  src={
                    link.photo_id
                      ? `/cdn/img/g/${link.product_id}/${link.photo_id}-160.webp`
                      : `/cdn/img/p/${link.product_id}-160.webp`
                  }
                  alt=""
                  width="48"
                  height="48"
                  loading="lazy"
                />
                <div>
                  <a href={`/product/${link.product_id}`}>
                    <strong>{link.name}</strong>
                  </a>
                  <small>
                    {link.active ? "Aktif" : "Program nonaktif"} · Est. komisi{" "}
                    {formatMoney(estCommission)} · {link.clicks || 0} klik (7h)
                  </small>
                </div>
              </div>
              {link.active && (
                <div className="affiliate-copy">
                  <button
                    className="button button-outline"
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard?.writeText(url).catch(() => {});
                      setCopiedId(link.id);
                      setTimeout(() => setCopiedId(""), 2000);
                    }}
                  >
                    {copiedId === link.id ? "Tersalin" : "Salin tautan"}
                  </button>
                  <a
                    className="button button-primary"
                    href={`https://wa.me/?text=${waText}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    WhatsApp
                  </a>
                </div>
              )}
            </div>
          );
        })}
        {affiliate?.links.length === 0 && (
          <p className="commerce-muted">
            Belum ada tautan. Pilih produk dari daftar di bawah untuk mulai
            berbagi.
          </p>
        )}
      </section>

      <section className="account-card commerce-panel">
        <div className="address-heading">
          <h3>Pilih produk affiliate</h3>
          <form
            className="store-search-form"
            onSubmit={(e) => {
              e.preventDefault();
              loadCatalog(catalogQuery);
            }}
          >
            <input
              type="search"
              placeholder="Cari produk komisi 3%..."
              value={catalogQuery}
              onChange={(e) => setCatalogQuery(e.target.value)}
            />
            <button type="submit" className="button button-outline">
              Cari
            </button>
          </form>
        </div>
        {catalog.length === 0 ? (
          <p className="commerce-muted">
            Belum ada produk affiliate yang cocok.
          </p>
        ) : (
          catalog.map((item) => {
            const est = Math.floor((Number(item.price || 0) * 3) / 100);
            const already = affiliate?.links.some(
              (l) => l.product_id === item.id,
            );
            return (
              <div className="commerce-record" key={item.id}>
                <div className="checkout-item-left">
                  <img
                    className="checkout-thumb"
                    src={
                      item.photo_id
                        ? `/cdn/img/g/${item.id}/${item.photo_id}-160.webp`
                        : `/cdn/img/p/${item.id}-160.webp`
                    }
                    alt=""
                    width="48"
                    height="48"
                    loading="lazy"
                  />
                  <div>
                    <a href={`/product/${item.id}`}>
                      <strong>{item.name}</strong>
                    </a>
                    <small>
                      {item.shop} · {formatMoney(item.price)} ·{" "}
                      <span className="text-success">
                        Komisi {formatMoney(est)}
                      </span>
                    </small>
                  </div>
                </div>
                <button
                  type="button"
                  className="button button-outline"
                  disabled={busy || already}
                  onClick={() => createLink(item.id)}
                >
                  {already ? "Sudah dibuat" : "Buat tautan"}
                </button>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}

const services = {
  pulsa: ["PULSA", "Pulsa"],
  "paket-data": ["DATA", "Paket Data"],
  "token-pln": ["PLN_PRA", "Token PLN"],
  ewallet: ["EWALLET", "E-Wallet"],
  game: ["GAME", "Game"],
  "gift-card": ["GIFT_CARD", "Gift Card"],
  social: ["SOCIAL", "Social & Live"],
  aplikasi: ["APP", "Aplikasi"],
};
const ppobStatus = {
  unpaid: "Menunggu pembayaran",
  pending: "Sedang diproses",
  successful: "Berhasil",
  failed: "Gagal, dana dikembalikan",
  refunded: "Dana dikembalikan",
  expired: "Kedaluwarsa",
  cancelled: "Dibatalkan",
};
const ppobMethodGroups = [
  ["ewallet", "Dompet & E-Wallet"],
  ["va", "Transfer Virtual Account"],
  ["other", "Kartu & Gerai"],
];

function detectOperator(phone) {
  const p4 = phone.slice(0, 4);
  if (/^0851/.test(p4)) return "by.U";
  if (/^08(11|12|13|21|22|23|52|53)/.test(p4)) return "Telkomsel";
  if (/^08(17|18|19|59|77|78)/.test(p4)) return "XL";
  if (/^08(31|32|33|38)/.test(p4)) return "Axis";
  if (/^08(14|15|16|55|56|57|58)/.test(p4)) return "Indosat";
  if (/^08(95|96|97|98|99)/.test(p4)) return "Tri";
  if (/^08(81|82|83|84|85|86|87|88|89)/.test(p4)) return "Smartfren";
  return "";
}

function matchOperatorName(detected, availableOperators) {
  if (!detected || !availableOperators.length) return "";
  const lower = detected.toLowerCase();
  return (
    availableOperators.find((op) => op.toLowerCase() === lower) ||
    availableOperators.find((op) => op.toLowerCase().includes(lower)) ||
    ""
  );
}

function normalizePhoneInput(raw) {
  const digits = String(raw || "").replace(/[^\d]/g, "");
  if (digits.startsWith("628")) return "0" + digits.slice(2);
  return digits;
}

export function DigitalServices({ slug, testStatus }) {
  const service = Object.hasOwn(services, slug) ? slug : "pulsa";
  const [category, title] = services[service];
  const servicePath = `/digital/${service}`;
  const sandbox = testStatus !== null;
  const modeQuery = sandbox
    ? `?mode=uji${testStatus === "failed" ? "&hasil=gagal" : ""}`
    : "";
  const isPhoneService = category === "PULSA" || category === "DATA";
  const isPln = category === "PLN_PRA";
  const isBrandSelectable = !isPhoneService && !isPln;

  const [catalog, setCatalog] = useState(null);
  const [brandLoading, setBrandLoading] = useState(false);
  const [activeBrandId, setActiveBrandId] = useState(null);
  const [brandSearch, setBrandSearch] = useState("");
  const [orders, setOrders] = useState(null);
  const [balance, setBalance] = useState(null);
  const [message, setMessage] = useState("");
  const [operator, setOperator] = useState("");
  const [detectedOp, setDetectedOp] = useState("");
  const [selected, setSelected] = useState("");
  const [recipient, setRecipient] = useState(
    sandbox ? sandboxRecipients[category] || "" : "",
  );
  const [recipientZone, setRecipientZone] = useState("");
  const [confirmation, setConfirmation] = useState(null);
  const [payMethod, setPayMethod] = useState("wallet");
  const [receiptOrder, setReceiptOrder] = useState(null);
  const [copiedSn, setCopiedSn] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadProducts(brandId = null) {
    if (brandId !== null) setBrandLoading(true);
    try {
      const qs = new URLSearchParams({ category });
      if (brandId) qs.set("brandId", String(brandId));
      const result = sandbox
        ? sandboxProducts(category)
        : await api("/ppob/products?" + qs.toString());
      setCatalog(result);
      if (result.activeBrandId) setActiveBrandId(result.activeBrandId);
      const zoneField = result.inquiryForm?.fields?.find((f) => f.role === "zone");
      if (zoneField?.type === "select" && zoneField.options?.length) {
        setRecipientZone((prev) =>
          zoneField.options.some((o) => o.value === prev)
            ? prev
            : zoneField.options[0].value,
        );
      } else if (!zoneField) {
        setRecipientZone("");
      }
    } finally {
      setBrandLoading(false);
    }
  }

  async function refresh() {
    if (sandbox) {
      const wallet = sandboxWallet();
      setOrders(wallet.orders);
      setBalance(wallet.balance);
      return;
    }

    await Promise.all([
      api("/ppob/orders").then(({ orders }) => setOrders(orders)),
      api("/wallet").then(({ balance }) => setBalance(balance)),
    ]).catch((error) => {
      if (error.status !== 401) setMessage(error.message);
    });
  }

  useEffect(() => {
    setCatalog(null);
    setActiveBrandId(null);
    setBrandSearch("");
    setOperator("");
    setDetectedOp("");
    setSelected("");
    setConfirmation(null);
    setRecipientZone("");
    setRecipient(sandbox ? sandboxRecipients[category] || "" : "");
    loadProducts().catch((error) => setMessage(error.message));
    refresh();
    if (!sandbox) {
      const params = new URLSearchParams(location.search);
      const returnedPpob = params.get("ppob");
      if (returnedPpob) {
        (async () => {
          for (let attempt = 0; attempt < 5; attempt++) {
            const res = await api(
              `/ppob/orders/${encodeURIComponent(returnedPpob)}/check`,
              {},
            ).catch(() => null);
            await refresh();
            if (res?.status && ppobStatus[res.status]) {
              setMessage(ppobStatus[res.status]);
            }
            if (
              res?.status &&
              !["unpaid", "pending"].includes(res.status)
            ) {
              const url = new URL(location.href);
              url.searchParams.delete("ppob");
              history.replaceState(null, "", url.pathname + url.search);
              break;
            }
            await new Promise((r) => setTimeout(r, 2500));
          }
        })();
      }
      try {
        const draft = JSON.parse(
          sessionStorage.getItem("lsa-ppob-draft:" + category) || "null",
        );
        if (draft?.recipient) setRecipient(draft.recipient);
        if (draft?.recipientZone) setRecipientZone(draft.recipientZone);
        if (draft?.code) setSelected(draft.code);
      } catch {}
    }
  }, [category, sandbox]);

  const pendingOrders = (orders || []).filter(
    ({ status }) => status === "pending" || status === "unpaid",
  );
  const hasPendingOrder = pendingOrders.length > 0;
  useEffect(() => {
    if (!hasPendingOrder || sandbox) return;
    const timer = setInterval(async () => {
      const firstPending = pendingOrders[0];
      if (firstPending) {
        await api(
          `/ppob/orders/${encodeURIComponent(firstPending.id)}/check`,
          {},
        ).catch(() => {});
      }
      await refresh();
    }, 6000);
    return () => clearInterval(timer);
  }, [hasPendingOrder, sandbox, pendingOrders[0]?.id]);

  const operators = [
    ...new Set(
      (catalog?.products || []).map(({ operator }) => operator).filter(Boolean),
    ),
  ];

  function handleRecipientChange(rawVal, fieldType) {
    let val = String(rawVal || "");
    if (isPln || fieldType === "numeric") {
      val = val.replace(/[^\d]/g, "").slice(0, isPln ? 12 : 24);
    } else if (isPhoneService) {
      val = normalizePhoneInput(val).slice(0, 15);
    } else {
      val = val.slice(0, 64);
    }
    setRecipient(val);
    if (isPhoneService) {
      if (val.length >= 4) {
        const rawDetected = detectOperator(val);
        const matched = matchOperatorName(rawDetected, operators);
        setDetectedOp(matched || rawDetected);
        if (matched && matched !== operator) {
          setOperator(matched);
          setSelected("");
        }
      } else {
        setDetectedOp("");
      }
    }
  }

  function refillTestBalance() {
    refillSandboxWallet();
    setMessage("Saldo diperbarui.");
    refresh();
  }

  async function checkPpobStatus(id) {
    setBusy(true);
    try {
      const res = await api(`/ppob/orders/${encodeURIComponent(id)}/check`, {});
      if (res?.status && ppobStatus[res.status]) setMessage(ppobStatus[res.status]);
      await refresh();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    setBusy(true);
    setMessage("");
    try {
      const chosenMethod = sandbox ? "wallet" : payMethod;
      const result = sandbox
        ? simulatePpob(confirmation, testStatus === "failed")
        : await api("/ppob/orders", { ...confirmation, method: chosenMethod });
      if (result.paymentUrl) {
        sessionStorage.removeItem("lsa-ppob-draft:" + category);
        window.location.href = result.paymentUrl;
        return;
      }
      setMessage(ppobStatus[result.status] || "Transaksi dicatat.");
      setConfirmation(null);
      sessionStorage.removeItem("lsa-ppob-draft:" + category);
      await refresh();
    } catch (error) {
      if (error.status === 401) {
        sessionStorage.setItem(
          "lsa-ppob-draft:" + category,
          JSON.stringify({
            recipient: confirmation.recipient,
            recipientZone: confirmation.recipientZone || "",
            code: confirmation.code,
          }),
        );
        navigate("/users/login?next=" + encodeURIComponent(location.pathname));
      } else setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  const brands = catalog?.brands || [];
  const filteredBrands = brandSearch.trim()
    ? brands.filter((b) =>
        b.name.toLowerCase().includes(brandSearch.trim().toLowerCase()),
      )
    : brands;
  const visibleBrands = filteredBrands.slice(0, 24);
  const activeBrand = brands.find((b) => b.id === activeBrandId) || brands[0] || null;
  const inquiryFields = catalog?.inquiryForm?.fields || [];
  const targetField =
    inquiryFields.find((f) => f.role === "target") ||
    inquiryFields[0] || {
      role: "target",
      name: isPln
        ? "Nomor Meter / ID Pelanggan"
        : isPhoneService
          ? "Nomor HP"
          : "ID / Nomor Tujuan",
      type: isPln || isPhoneService ? "numeric" : "text",
      required: true,
      placeholder: isPln
        ? "Masukkan 11-12 digit nomor meter PLN"
        : isPhoneService
          ? "Contoh: 081234567890"
          : "Masukkan ID / nomor tujuan",
    };
  const zoneField = inquiryFields.find((f) => f.role === "zone") || null;

  const activeOperator = isPhoneService
    ? operator
    : activeBrand?.name || operators[0] || "";
  const showProductsGrid = isPln
    ? recipient.length >= 11
    : isPhoneService
      ? Boolean(activeOperator)
      : true;
  const filteredProducts = isPhoneService
    ? (catalog?.products || []).filter(
        (row) => !activeOperator || row.operator === activeOperator,
      )
    : catalog?.products || [];
  const product = (catalog?.products || []).find(({ code }) => code === selected);
  const enabled = catalog?.available && (brands.length > 0 || (catalog?.products || []).length > 0);
  const availableMethods = sandbox
    ? [{ id: "wallet", label: "Saldo Wallet", group: "ewallet" }]
    : catalog?.methods?.length
      ? catalog.methods
      : [{ id: "wallet", label: "Saldo Wallet", group: "ewallet" }];
  const walletShortfall =
    confirmation && balance !== null && balance < confirmation.amount;
  const insufficientBalance =
    (sandbox || payMethod === "wallet") && Boolean(walletShortfall);
  const shortfall = walletShortfall
    ? Math.max(10000, confirmation.amount - balance)
    : 0;
  const activeMethodObj = availableMethods.find((m) => m.id === payMethod);
  const recentRecipients = [
    ...new Set(
      (orders || [])
        .filter((o) => o.category === category)
        .map((o) => o.recipient),
    ),
  ].slice(0, 3);

  const canSubmitOrder =
    Boolean(selected) &&
    Boolean(recipient.trim()) &&
    (!zoneField || !zoneField.required || Boolean(recipientZone.trim()));

  return (
    <div className="commerce-stack digital-layout">
      <nav className="commerce-tabs" aria-label="Jenis layanan">
        {Object.entries(services).map(([name, [code, label]]) => (
          <a
            key={code}
            href={`/digital/${name}${modeQuery}`}
            aria-current={category === code ? "page" : undefined}
          >
            {label}
          </a>
        ))}
      </nav>
      <section className="account-card commerce-panel">
        <h2 className="sr-only">{title}</h2>
        {sandbox && (
          <div className="checkout-notice" role="status">
            <strong>Mode Simulasi Internal</strong> — Tidak memotong Wallet asli
            dan tidak mengirim transaksi nyata.{" "}
            <a className="text-action" href={servicePath}>
              Gunakan layanan asli
            </a>
          </div>
        )}
        {balance !== null && (
          <div className="commerce-heading">
            {sandbox ? (
              <span className="text-action">
                Saldo simulasi {formatMoney(balance)}
              </span>
            ) : (
              <a className="text-action" href="/users/wallet">
                Wallet {formatMoney(balance)}
              </a>
            )}
          </div>
        )}
        {catalog === null && !message && (
          <p role="status">Layanan sedang dimuat.</p>
        )}
        {catalog && !enabled && (
          <div className="empty-state">
            <p>
              {catalog.available
                ? `Produk ${title} sedang diperbarui oleh penyedia. Silakan coba beberapa saat lagi.`
                : `Layanan ${title} belum tersedia saat ini.`}
            </p>
            <button
              type="button"
              className="button button-outline"
              onClick={() => {
                setCatalog(null);
                setMessage("");
                loadProducts().catch((error) => setMessage(error.message));
              }}
            >
              Muat ulang
            </button>
          </div>
        )}
        {enabled && !confirmation && (
          <form
            className="ppob-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (product && canSubmitOrder) {
                const defaultMethod =
                  sandbox || balance === null || balance >= product.price
                    ? "wallet"
                    : availableMethods.find((m) => m.id === "other_qris")?.id ||
                      availableMethods.find((m) => m.id !== "wallet")?.id ||
                      "wallet";
                setPayMethod(defaultMethod);
                setConfirmation({
                  id: crypto.randomUUID(),
                  category,
                  brandId: product.brandId || activeBrandId || null,
                  code: product.code,
                  amount: product.price,
                  recipient: recipient.trim(),
                  recipientZone: zoneField ? recipientZone.trim() : "",
                });
              }
            }}
          >
            {isBrandSelectable && brands.length > 0 && (
              <div className="ppob-step">
                <div className="ppob-input-head">
                  <span className="ppob-step-label">
                    1. Pilih {title} ({brands.length} tersedia)
                  </span>
                  {brands.length > 10 && (
                    <input
                      type="search"
                      className="ppob-brand-search"
                      placeholder={`Cari ${title.toLowerCase()}...`}
                      value={brandSearch}
                      onChange={(e) => setBrandSearch(e.target.value)}
                      aria-label={`Cari ${title}`}
                    />
                  )}
                </div>
                <div className="ppob-provider-pills" role="group" aria-label={`Pilih ${title}`}>
                  {visibleBrands.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      className={`ppob-provider-pill${activeBrand?.id === b.id ? " is-active" : ""}`}
                      onClick={() => {
                        if (b.id === activeBrandId) return;
                        setActiveBrandId(b.id);
                        setSelected("");
                        setRecipientZone("");
                        loadProducts(b.id).catch((err) => setMessage(err.message));
                      }}
                    >
                      {b.name}
                    </button>
                  ))}
                  {filteredBrands.length > visibleBrands.length && (
                    <span className="commerce-muted ppob-more-hint">
                      +{filteredBrands.length - visibleBrands.length} lainnya — ketik untuk mencari
                    </span>
                  )}
                </div>
              </div>
            )}

            <div className="ppob-step">
              <div className="ppob-input-head">
                <label className="ppob-step-label" htmlFor="ppob-recipient">
                  {isBrandSelectable ? "2. " : "1. "}
                  {targetField.name}
                </label>
                {isPhoneService && detectedOp && (
                  <span className="ppob-detected-badge">
                    Terdeteksi: <strong>{detectedOp}</strong>
                  </span>
                )}
                {isPln && recipient.length >= 11 && (
                  <span className="ppob-detected-badge">Nomor meter valid</span>
                )}
              </div>
              <div className={`ppob-target-grid${zoneField ? " has-zone" : ""}`}>
                <input
                  id="ppob-recipient"
                  className="ppob-recipient-input"
                  type={targetField.type === "email" ? "email" : "text"}
                  inputMode={
                    isPln || isPhoneService || targetField.type === "numeric"
                      ? "numeric"
                      : targetField.type === "email"
                        ? "email"
                        : "text"
                  }
                  name="recipient"
                  required
                  readOnly={sandbox}
                  value={recipient}
                  placeholder={targetField.placeholder || targetField.name}
                  pattern={
                    isPln
                      ? "[0-9]{11,12}"
                      : isPhoneService
                        ? "08[0-9]{7,12}"
                        : undefined
                  }
                  onChange={(event) =>
                    handleRecipientChange(event.target.value, targetField.type)
                  }
                />
                {zoneField && (
                  zoneField.type === "select" && zoneField.options?.length ? (
                    <select
                      id="ppob-zone"
                      className="ppob-recipient-input"
                      aria-label={zoneField.name}
                      required={zoneField.required}
                      value={recipientZone}
                      onChange={(e) => setRecipientZone(e.target.value)}
                    >
                      {zoneField.options.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="ppob-zone"
                      className="ppob-recipient-input"
                      type="text"
                      aria-label={zoneField.name}
                      required={zoneField.required}
                      value={recipientZone}
                      placeholder={zoneField.placeholder || zoneField.name}
                      maxLength={32}
                      onChange={(e) => setRecipientZone(e.target.value)}
                    />
                  )
                )}
              </div>
              {catalog?.inquiryForm?.notice && (
                <details className="ppob-guide-note">
                  <summary>Panduan pengisian {activeBrand?.name || title}</summary>
                  <p>{catalog.inquiryForm.notice}</p>
                </details>
              )}
              {recentRecipients.length > 0 && !sandbox && (
                <div className="variant-chips ppob-recent-chips">
                  {recentRecipients.map((num) => (
                    <button
                      key={num}
                      type="button"
                      className="variant-chip"
                      onClick={() => {
                        const m = /^(.+?)\s*\(([^()]+)\)$/.exec(num);
                        if (m && zoneField) {
                          handleRecipientChange(m[1], targetField.type);
                          setRecipientZone(m[2]);
                        } else {
                          handleRecipientChange(num, targetField.type);
                        }
                      }}
                    >
                      {num}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {isPhoneService && operators.length > 1 && (
              <div className="ppob-provider-row">
                <span className="commerce-muted ppob-op-label">Operator:</span>
                <div className="ppob-provider-pills">
                  {operators.map((entry) => (
                    <button
                      key={entry}
                      type="button"
                      className={`ppob-provider-pill${activeOperator === entry ? " is-active" : ""}`}
                      onClick={() => {
                        setOperator(entry);
                        setSelected("");
                      }}
                    >
                      {entry}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="ppob-step">
              <span className="ppob-step-label">
                {isBrandSelectable ? "3. " : "2. "}Pilih nominal{" "}
                {activeOperator ? `(${activeOperator})` : ""}
              </span>
              {brandLoading ? (
                <p role="status" className="commerce-muted">
                  Memuat daftar produk {activeBrand?.name || ""}...
                </p>
              ) : !showProductsGrid ? (
                <div className="ppob-prompt-box">
                  <p>
                    {isPln
                      ? "Masukkan 11-12 digit nomor meter PLN terlebih dahulu untuk menampilkan pilihan token."
                      : "Masukkan nomor HP terlebih dahulu (minimal 4 digit, mis. 0812) agar sistem otomatis mendeteksi operator dan menampilkan pilihan nominal."}
                  </p>
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="ppob-prompt-box">
                  <p>Produk untuk {activeOperator || title} sedang kosong. Pilih layanan/brand lain.</p>
                </div>
              ) : (
                <div className="ppob-grid" role="radiogroup" aria-label="Pilih nominal">
                  {filteredProducts.map((row) => (
                    <button
                      key={row.code}
                      type="button"
                      role="radio"
                      aria-checked={selected === row.code}
                      className={`ppob-card${selected === row.code ? " is-selected" : ""}`}
                      onClick={() => setSelected(row.code)}
                    >
                      <span className="ppob-card-op">{row.typeName || row.operator || title}</span>
                      <strong className="ppob-card-name">{row.name}</strong>
                      <span className="ppob-card-price">{formatMoney(row.price)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="ppob-action-bar">
              <div className="ppob-action-summary">
                {product ? (
                  <>
                    <small>{product.operator || title} · {product.name}</small>
                    <strong>{formatMoney(product.price)}</strong>
                  </>
                ) : (
                  <small className="commerce-muted">Pilih nominal untuk melanjutkan</small>
                )}
              </div>
              <button
                className="button button-primary"
                disabled={!canSubmitOrder}
              >
                Periksa pesanan
              </button>
            </div>
          </form>
        )}
        {confirmation && (
          <div className="digital-confirm">
            <p>
              Produk: <strong>{product?.operator ? `${product.operator} · ` : ""}{product?.name}</strong>
            </p>
            <p>
              Tujuan:{" "}
              <strong>
                {confirmation.recipient}
                {confirmation.recipientZone ? ` (${confirmation.recipientZone})` : ""}
              </strong>
            </p>
            <p>
              Total pembayaran: <strong>{formatMoney(confirmation.amount)}</strong>
            </p>
            {!sandbox && availableMethods.length > 1 && (
              <div className="ppob-payment-methods">
                <span className="ppob-step-label">Pilih metode pembayaran</span>
                {ppobMethodGroups.map(([groupKey, groupLabel]) => {
                  const groupItems = availableMethods.filter(
                    (m) => (m.group || "other") === groupKey,
                  );
                  if (!groupItems.length) return null;
                  return (
                    <div key={groupKey} className="payment-method-group">
                      <span className="payment-group-label">{groupLabel}</span>
                      <div className="ppob-method-grid">
                        {groupItems.map((m) => {
                          const isWallet = m.id === "wallet";
                          const walletLack =
                            isWallet &&
                            balance !== null &&
                            balance < confirmation.amount;
                          return (
                            <label
                              key={m.id}
                              className={`payment-option-card${payMethod === m.id ? " is-selected" : ""}`}
                            >
                              <input
                                type="radio"
                                name="ppobPaymentMethod"
                                value={m.id}
                                checked={payMethod === m.id}
                                onChange={() => setPayMethod(m.id)}
                              />
                              <span
                                className="payment-logo-badge"
                                aria-hidden="true"
                              >
                                <img
                                  className="payment-logo-img"
                                  src={`/payments/${m.id}.svg?v=20261214`}
                                  alt=""
                                  width="62"
                                  height="30"
                                  loading="lazy"
                                  decoding="async"
                                />
                              </span>
                              <span className="payment-option-info">
                                <strong>{m.label}</strong>
                                {isWallet && balance !== null && (
                                  <small>
                                    Saldo {formatMoney(balance)}
                                    {walletLack
                                      ? ` · Kurang ${formatMoney(confirmation.amount - balance)}`
                                      : ""}
                                  </small>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {insufficientBalance && (
              <p className="checkout-inline-error">
                Saldo Wallet belum cukup. Pilih metode pembayaran lain di atas atau{" "}
                {sandbox ? (
                  <button
                    className="text-action"
                    type="button"
                    onClick={refillTestBalance}
                  >
                    Isi saldo
                  </button>
                ) : (
                  <a
                    className="text-action"
                    href={`/users/wallet?amount=${shortfall}&next=${encodeURIComponent(servicePath)}`}
                    onClick={() => {
                      sessionStorage.setItem(
                        "lsa-ppob-draft:" + category,
                        JSON.stringify({
                          recipient: confirmation.recipient,
                          recipientZone: confirmation.recipientZone || "",
                          code: confirmation.code,
                        }),
                      );
                    }}
                  >
                    Isi saldo
                  </a>
                )}
              </p>
            )}
            <div className="commerce-actions">
              <button
                className="button button-outline"
                disabled={busy}
                type="button"
                onClick={() => {
                  setConfirmation(null);
                  loadProducts(activeBrandId).catch((error) => setMessage(error.message));
                }}
              >
                Kembali edit
              </button>
              <button
                className="button button-primary"
                type="button"
                disabled={busy || insufficientBalance}
                onClick={pay}
              >
                {busy
                  ? "Memproses..."
                  : payMethod === "wallet" || sandbox
                    ? "Bayar dengan Wallet"
                    : `Bayar via ${activeMethodObj?.label || "Midtrans"}`}
              </button>
            </div>
          </div>
        )}
        <p className="commerce-message" role="status">
          {message}
        </p>
      </section>

      {receiptOrder && (
        <section className="account-card commerce-panel ppob-receipt">
          <div className="address-card-head">
            <h3>Struk transaksi digital</h3>
            <button
              type="button"
              className="text-action"
              onClick={() => setReceiptOrder(null)}
            >
              Tutup
            </button>
          </div>
          <p>
            Produk: <strong>{receiptOrder.product_name}</strong>
          </p>
          <p>
            Tujuan: <strong>{receiptOrder.recipient}</strong>
          </p>
          <p>
            Total: <strong>{formatMoney(receiptOrder.price)}</strong> ·{" "}
            {ppobStatus[receiptOrder.status]}
          </p>
          {receiptOrder.serial_number && (
            <p>
              {receiptOrder.category === "PLN_PRA" ? "Token" : "Nomor seri"}:{" "}
              <strong>{receiptOrder.serial_number}</strong>
            </p>
          )}
          <small className="commerce-muted">
            {dateLabel(receiptOrder.created_at)}
          </small>
          <div className="commerce-actions">
            <button
              type="button"
              className="button button-outline"
              onClick={() => window.print()}
            >
              Cetak struk
            </button>
          </div>
        </section>
      )}

      {orders?.length > 0 && (
        <section className="account-card commerce-panel">
          <h3>Riwayat produk digital</h3>
          {orders.map((order) => (
            <div className="commerce-record" key={order.id}>
              <div>
                <strong>{order.product_name}</strong>
                <small>
                  {order.recipient} · {ppobStatus[order.status]} ·{" "}
                  {dateLabel(order.created_at)}
                </small>
                {order.serial_number && (
                  <p>
                    {order.category === "PLN_PRA" ? "Token" : "Nomor seri"}{" "}
                    <strong>{order.serial_number}</strong>{" "}
                    <button
                      type="button"
                      className="text-action"
                      onClick={() => {
                        navigator.clipboard
                          ?.writeText(order.serial_number)
                          .catch(() => {});
                        setCopiedSn(order.id);
                        setTimeout(() => setCopiedSn(""), 2000);
                      }}
                    >
                      {copiedSn === order.id ? "Tersalin" : "Salin"}
                    </button>
                  </p>
                )}
              </div>
              <div className="commerce-actions">
                <strong>{formatMoney(order.price)}</strong>
                {order.status === "unpaid" && order.payment_url && !sandbox && (
                  <a
                    className="button button-primary button-sm"
                    href={order.payment_url}
                  >
                    Lanjutkan bayar
                  </a>
                )}
                {(order.status === "pending" || order.status === "unpaid") &&
                  !sandbox && (
                    <button
                      type="button"
                      className="text-action"
                      disabled={busy}
                      onClick={() => checkPpobStatus(order.id)}
                    >
                      Perbarui status
                    </button>
                  )}
                {order.status === "successful" && (
                  <button
                    type="button"
                    className="text-action"
                    onClick={() => setReceiptOrder(order)}
                  >
                    Struk
                  </button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
