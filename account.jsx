import "./views.css";
import React, {
  Component,
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { navigate } from "./router.js";

import { api } from "./client-api.js";

const CHUNK_RELOAD_KEY = "lsa-chunk-reload-at";
function isChunkLoadError(error) {
  const msg = String(error?.message || error || "");
  return /dynamically imported module|Importing a module script failed|Failed to fetch|ChunkLoadError|Loading chunk|Unable to preload CSS/i.test(
    msg,
  );
}
function tryChunkReload() {
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
    if (Date.now() - last > 30000) {
      sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
      location.reload();
      return true;
    }
  } catch {}
  return false;
}
function lazyWithRetry(loader) {
  return lazy(() =>
    loader().catch((error) => {
      if (isChunkLoadError(error) && tryChunkReload()) {
        return new Promise(() => {});
      }
      throw error;
    }),
  );
}
class PanelErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    if (isChunkLoadError(error)) tryChunkReload();
  }
  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }
  render() {
    if (this.state.error) {
      return (
        <section className="account-card account-form" role="alert">
          <h3>Halaman perlu dimuat ulang</h3>
          <p className="commerce-muted">
            {isChunkLoadError(this.state.error)
              ? "Versi terbaru aplikasi tersedia. Muat ulang halaman untuk melanjutkan."
              : "Terjadi kendala saat menampilkan bagian ini."}
          </p>
          <div className="commerce-actions">
            <button
              type="button"
              className="button button-primary"
              onClick={() => location.reload()}
            >
              Muat ulang halaman
            </button>
          </div>
        </section>
      );
    }
    return this.props.children;
  }
}

const FlashManagement = lazyWithRetry(() =>
  import("./seller.jsx").then((m) => ({ default: m.FlashManagement })),
);
const ProductEditor = lazyWithRetry(() =>
  import("./seller.jsx").then((m) => ({ default: m.ProductEditor })),
);
const SellerWorkspace = lazyWithRetry(() =>
  import("./seller.jsx").then((m) => ({ default: m.SellerWorkspace })),
);
const AffiliatePanel = lazyWithRetry(() =>
  import("./commerce-ui.jsx").then((m) => ({ default: m.AffiliatePanel })),
);
const DigitalServices = lazyWithRetry(() =>
  import("./commerce-ui.jsx").then((m) => ({ default: m.DigitalServices })),
);
const WalletAdmin = lazyWithRetry(() =>
  import("./commerce-ui.jsx").then((m) => ({ default: m.WalletAdmin })),
);
const WalletPanel = lazyWithRetry(() =>
  import("./commerce-ui.jsx").then((m) => ({ default: m.WalletPanel })),
);
const panelFallback = (
  <div className="account-card account-loading-card" aria-busy="true">
    <span className="skeleton-block skeleton-line medium" aria-hidden="true" />
    <span className="skeleton-block skeleton-line wide" aria-hidden="true" />
  </div>
);
export { api };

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

const fallbackCategories = [
  "Elektronik",
  "Handphone & Tablet",
  "Komputer & Laptop",
  "Pakaian",
  "Sepatu",
  "Tas & Aksesori",
  "Perawatan & Kecantikan",
  "Rumah Tangga",
  "Makanan & Minuman",
  "Alat Tulis & Kantor",
];
const paymentLabels = {
  pending: "Menunggu pembayaran",
  paid: "Dibayar",
  cancelled: "Dibatalkan",
  expired: "Kedaluwarsa",
  failed: "Gagal",
};
const shipmentLabels = {
  pending: "Menunggu diproses",
  booked: "Resi dibuat",
  submitting: "Pengiriman sedang dibuat",
  awb_ready: "Resi terbit",
  confirmed: "Pengiriman dikonfirmasi",
  ready_for_pickup: "Siap dijemput",
  picked_up: "Paket dijemput",
  collected: "Paket dijemput",
  in_transit: "Dalam perjalanan",
  out_for_delivery: "Sedang diantar",
  delivered: "Paket diterima",
  failed: "Pengiriman bermasalah",
  cancelled: "Pengiriman dibatalkan",
  returned: "Paket dikembalikan",
  problem: "Ada kendala pengiriman",
  unknown: "Status sedang diperiksa",
  cancel_requested: "Pembatalan diajukan",
  expired: "Pengiriman kedaluwarsa",
};
const shipmentSteps = [
  "Resi dibuat",
  "Paket dijemput",
  "Dalam perjalanan",
  "Paket diterima",
];
const orderFilters = [
  ["all", "Semua"],
  ["pending", "Belum bayar"],
  ["processing", "Diproses"],
  ["shipping", "Dikirim"],
  ["completed", "Selesai"],
  ["cancelled", "Dibatalkan"],
  ["return", "Pengembalian"],
];
function orderFilterKey(order) {
  const shipmentStatus = String(order.shipment_status || "")
    .toLowerCase()
    .replaceAll("-", "_")
    .replaceAll(" ", "_");
  const cancelledStatuses = ["cancelled", "expired", "failed"];
  const shippingStatuses = [
    "picked_up",
    "collected",
    "picked",
    "received_by_courier",
    "in_transit",
    "out_for_delivery",
    "on_process",
    "on_delivery",
  ];

  if (order.completed_at) return "completed";
  if (order.refund_status || order.complaint) return "return";
  if (cancelledStatuses.includes(order.status)) return "cancelled";
  if (order.status === "pending") return "pending";
  if (shipmentStatus === "delivered")
    return order.completion_due_at ? "shipping" : "completed";
  if (shippingStatuses.includes(shipmentStatus)) return "shipping";
  return "processing";
}
function ShipmentTracking({ order }) {
  const [copied, setCopied] = useState(false);
  const status = String(order.shipment_status || "")
    .toLowerCase()
    .replaceAll("-", "_")
    .replaceAll(" ", "_");
  const isError = [
    "failed",
    "problem",
    "returned",
    "cancelled",
    "expired",
  ].includes(status);
  const stage =
    status === "delivered"
      ? 3
      : [
            "out_for_delivery",
            "in_transit",
            "on_process",
            "on_delivery",
          ].includes(status)
        ? 2
        : ["picked_up", "collected", "picked", "received_by_courier"].includes(
              status,
            )
          ? 1
          : order.shipment_id || order.awb
            ? 0
            : -1;
  if (!order.shipment_status && !order.awb && !order.shipment_id) {
    return (
      <p className="shipment-waiting">
        Pembayaran diterima. Resi sedang dibuat otomatis.
      </p>
    );
  }
  return (
    <section className="shipment-tracking" aria-label="Pelacakan paket">
      <p>
        <strong>Pengiriman</strong>
        {order.courier &&
          ` · ${order.courier}${order.courier_service ? " " + order.courier_service : ""}`}
      </p>
      {order.awb ? (
        <p className="shipment-awb-row">
          <span>
            Nomor resi: <strong>{order.awb}</strong>
          </span>
          <button
            type="button"
            className="text-action"
            onClick={() => {
              navigator.clipboard?.writeText(order.awb).catch(() => {});
              setCopied(true);
              setTimeout(() => setCopied(false), 1800);
            }}
          >
            {copied ? "Tersalin" : "Salin resi"}
          </button>
        </p>
      ) : (
        <p>Nomor resi sedang disiapkan.</p>
      )}
      {isError ? (
        <p className="shipment-error-note" role="status">
          Pengiriman mengalami kendala ({shipmentLabels[status] || order.shipment_status}). Hubungi bantuan jika paket belum bergerak.
        </p>
      ) : (
        <ol className="shipment-steps">
          {shipmentSteps.map((label, index) => (
            <li key={label} className={index <= stage ? "is-complete" : ""}>
              {label}
            </li>
          ))}
        </ol>
      )}
      <p className="shipment-current">
        Status:{" "}
        <strong>
          {shipmentLabels[status] || order.shipment_status || "Menunggu resi"}
        </strong>
      </p>
      {order.shipment_history?.length > 0 && (
        <details className="shipment-history">
          <summary>Riwayat pelacakan</summary>
          <ol>
            {order.shipment_history.map((event, index) => (
              <li key={index}>
                <span>{event.description}</span>
                {event.at && (
                  <small>
                    {new Date(event.at).toLocaleString("id-ID", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </small>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
const input = (name, label, type = "text", extra = {}) => {
  const { key, ...rest } = extra;
  return (
    <label key={key}>
      {label}
      <input name={name} type={type} required {...rest} />
    </label>
  );
};
function assertValidAddress(address) {
  if (!address?.regionCode)
    throw new Error(
      "Tunggu daftar wilayah selesai dimuat lalu pilih provinsi hingga kelurahan atau desa.",
    );
  if (!/^\+?\d{8,16}$/.test(String(address.phone || "").trim()))
    throw new Error(
      "Nomor telepon harus 8 sampai 16 angka (boleh diawali tanda +).",
    );
}
const regionRequests = new Map();

function useRegionOptions(parent, retry) {
  const [result, setResult] = useState({ parent: null, regions: [] });
  useEffect(() => {
    if (parent === null) return;
    let current = true;
    if (!regionRequests.has(parent)) {
      const request = api(
        "/regions?parent=" + encodeURIComponent(parent),
      ).catch((error) => {
        regionRequests.delete(parent);
        throw error;
      });
      regionRequests.set(parent, request);
    }
    regionRequests
      .get(parent)
      .then(({ regions }) => {
        if (current) setResult({ parent, retry, regions });
      })
      .catch(() => {
        if (current) setResult({ parent, retry, regions: [], failed: true });
      });
    return () => {
      current = false;
    };
  }, [parent, retry]);
  return result.parent === parent && result.retry === retry
    ? result
    : { regions: [], loading: parent !== null };
}

function RegionFields({ regionCode, fallbackCity }) {
  const [codes, setCodes] = useState(() =>
    [2, 5, 8, 13].map((length) => regionCode?.slice(0, length) || ""),
  );
  const [retry, setRetry] = useState(0);
  const [searchText, setSearchText] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [searching, setSearching] = useState(false);
  const [province, city, district, village] = codes;
  const lists = [
    useRegionOptions("", retry),
    useRegionOptions(province || null, retry),
    useRegionOptions(city || null, retry),
    useRegionOptions(district || null, retry),
  ];
  const labels = [
    "Provinsi",
    "Kabupaten atau kota",
    "Kecamatan",
    "Kelurahan atau desa",
  ];
  const zipcode =
    lists[3].regions.find(({ code }) => code === village)?.zipcode || "";

  useEffect(() => {
    const q = searchText.trim();
    if (q.length < 2) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    let active = true;
    setSearching(true);
    const timer = setTimeout(() => {
      api("/regions/search?q=" + encodeURIComponent(q))
        .then(({ regions }) => {
          if (active) setSuggestions(regions || []);
        })
        .catch(() => {
          if (active) setSuggestions([]);
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchText]);

  return (
    <>
      <div className="region-quick-search">
        <label>
          Cari cepat kelurahan, kecamatan, atau kode pos
          <input
            type="search"
            value={searchText}
            placeholder="Contoh: Kemang, Coblong, atau 12730"
            onChange={(event) => setSearchText(event.target.value)}
          />
        </label>
        {searching && <small className="commerce-muted">Mencari wilayah...</small>}
        {suggestions.length > 0 && (
          <ul className="region-suggest-list" role="listbox">
            {suggestions.map((item) => (
              <li key={item.code}>
                <button
                  type="button"
                  onClick={() => {
                    setCodes(
                      [2, 5, 8, 13].map((len) => item.code.slice(0, len)),
                    );
                    setSearchText("");
                    setSuggestions([]);
                  }}
                >
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {fallbackCity && !regionCode && !village && (
        <small className="commerce-muted">
          Pilih ulang wilayah untuk {fallbackCity} agar ongkir terhitung akurat.
        </small>
      )}
      {labels.map((label, index) => (
        <label key={label}>
          {label}
          <div className="region-select-wrap" aria-busy={lists[index].loading}>
            <select
              required
              aria-label={label}
              value={codes[index]}
              aria-busy={lists[index].loading}
              disabled={
                lists[index].loading || (index > 0 && !codes[index - 1])
              }
              onChange={(event) => {
                const value = event.target.value;
                setCodes((previous) =>
                  previous.map((code, position) =>
                    position < index ? code : position === index ? value : "",
                  ),
                );
              }}
            >
              <option value="">
                {lists[index].loading ? " " : "Pilih " + label.toLowerCase()}
              </option>
              {lists[index].regions.map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
            {lists[index].loading && (
              <>
                <span
                  className="skeleton-block region-select-skeleton"
                  aria-hidden="true"
                ></span>
                <span className="sr-only" role="status">
                  Daftar {label.toLowerCase()} sedang dimuat
                </span>
              </>
            )}
          </div>
        </label>
      ))}
      {lists.some(({ failed }) => failed) && (
        <p role="status">
          Daftar wilayah belum dapat dimuat.{" "}
          <button
            type="button"
            className="text-action"
            onClick={() => setRetry((value) => value + 1)}
          >
            Coba lagi
          </button>
        </p>
      )}
      <label>
        Kode pos
        <input value={zipcode} readOnly aria-label="Kode pos" />
      </label>
      <input
        type="hidden"
        name="regionCode"
        value={lists.some(({ loading }) => loading) ? "" : zipcode ? village : ""}
      />
      {lists.some(({ loading }) => loading) && (
        <p role="status" className="commerce-muted">
          Daftar wilayah sedang dimuat…
        </p>
      )}
    </>
  );
}

function AddressFields({ address } = {}) {
  return (
    <>
      {input("name", "Nama kontak", "text", {
        maxLength: 80,
        defaultValue: address?.name,
      })}
      {input("phone", "Nomor telepon", "tel", {
        defaultValue: address?.phone,
        inputMode: "tel",
        minLength: 8,
        maxLength: 18,
        pattern: "\\+?[0-9]{8,16}",
        title: "Gunakan 8 sampai 16 angka (boleh diawali +).",
      })}
      <RegionFields
        regionCode={address?.regionCode}
        fallbackCity={address?.location?.city}
      />
      {input("address", "Alamat lengkap", "text", {
        minLength: 8,
        maxLength: 250,
        defaultValue: address?.address,
      })}
    </>
  );
}

function fullAddressLine(addr) {
  if (!addr) return "";
  const loc = addr.location || {};
  return [
    addr.address,
    loc.subdistrict,
    loc.district,
    loc.city,
    loc.province,
    loc.zipcode,
  ]
    .filter(Boolean)
    .join(", ");
}
let root;

function EyeIcon({ visible }) {
  return (
    <svg
      className="eye-toggle-svg"
      data-visible={visible}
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
  );
}

function PasswordField({
  name,
  label,
  autoComplete,
  helper = "Minimal 8 karakter, huruf kecil, huruf besar, dan simbol.",
  required = true,
  validateLive = false,
}) {
  const [visible, setVisible] = useState(false);
  const [value, setValue] = useState("");
  const [touched, setTouched] = useState(false);
  const inputRef = useRef(null);
  const missing = [];
  if (validateLive) {
    if (value.length < 8) missing.push("minimal 8 karakter");
    if (!/[a-z]/.test(value)) missing.push("huruf kecil");
    if (!/[A-Z]/.test(value)) missing.push("huruf besar");
    if (!/[^A-Za-z0-9]/.test(value)) missing.push("simbol");
  }
  const customError =
    validateLive && value.length > 128
      ? "Kata sandi maksimal 128 karakter."
      : validateLive && missing.length > 0
        ? `Kata sandi belum sesuai (kurang: ${missing.join(", ")}).`
        : "";
  const warning =
    validateLive && (touched || value.length > 0) ? customError : "";
  useEffect(() => {
    inputRef.current?.setCustomValidity(validateLive ? customError : "");
  }, [validateLive, customError]);
  return (
    <label className="password-field">
      {label}
      <div className={`password-input-wrap${warning ? " is-invalid" : ""}`}>
        <input
          ref={inputRef}
          name={name}
          type={visible ? "text" : "password"}
          minLength={8}
          maxLength={128}
          autoComplete={autoComplete}
          required={required}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => setTouched(true)}
        />
        <button
          type="button"
          className="password-toggle-icon"
          aria-pressed={visible}
          aria-label={visible ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
          onClick={() => setVisible((v) => !v)}
        >
          <EyeIcon visible={visible} />
        </button>
      </div>
      {warning ? (
        <small className="field-warning" role="alert">
          {warning}
        </small>
      ) : (
        helper && <small className="commerce-muted">{helper}</small>
      )}
    </label>
  );
}

function UsernameField({ defaultValue = "" }) {
  const [value, setValue] = useState(defaultValue);
  const [touched, setTouched] = useState(false);
  const [state, setState] = useState({ status: "idle", checked: "" });
  const trimmed = value.trim().toLowerCase();
  const formatValid = /^[a-z0-9_]{3,24}$/.test(trimmed);

  useEffect(() => {
    if (!formatValid) {
      setState({ status: "idle", checked: "" });
      return;
    }
    let cancelled = false;
    setState({ status: "checking", checked: trimmed });
    const timer = setTimeout(() => {
      api("/auth/check-username?username=" + encodeURIComponent(trimmed))
        .then((res) => {
          if (cancelled) return;
          setState({
            status: res.available ? "available" : "taken",
            checked: trimmed,
          });
        })
        .catch(() => {
          if (!cancelled) setState({ status: "idle", checked: "" });
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed, formatValid]);

  const warning =
    (touched || value.length > 0) && !formatValid
      ? !value.trim()
        ? "Username wajib diisi."
        : "Username harus 3–24 karakter: huruf, angka, atau garis bawah."
      : state.checked === trimmed && state.status === "taken"
        ? "Username sudah terpakai. Pilih username lain."
        : "";

  return (
    <label>
      Username
      <input
        name="username"
        type="text"
        required
        minLength={3}
        maxLength={24}
        pattern="[A-Za-z0-9_]{3,24}"
        placeholder="Contoh: budi_santoso"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        className={warning ? "is-invalid" : ""}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => setTouched(true)}
      />
      {warning ? (
        <small className="field-warning" role="alert">
          {warning}
        </small>
      ) : state.checked === trimmed && state.status === "available" ? (
        <small className="field-ok">Username tersedia.</small>
      ) : (
        <small className="commerce-muted">
          3–24 karakter: huruf, angka, atau garis bawah.
        </small>
      )}
    </label>
  );
}

function OtpInput({ name = "code", length = 6, onChangeCode }) {
  const [digits, setDigits] = useState(() => Array(length).fill(""));
  const refs = useRef([]);
  const joined = digits.join("");

  useEffect(() => {
    onChangeCode?.(joined);
  }, [joined]);

  function updateAt(index, raw) {
    const cleanDigits = raw.replace(/\D/g, "");
    if (!cleanDigits) {
      setDigits((prev) => {
        const next = [...prev];
        next[index] = "";
        return next;
      });
      return;
    }
    if (cleanDigits.length > 1) {
      const next = [...digits];
      for (let i = 0; i < cleanDigits.length && index + i < length; i++) {
        next[index + i] = cleanDigits[i];
      }
      setDigits(next);
      const focusIdx = Math.min(length - 1, index + cleanDigits.length);
      refs.current[focusIdx]?.focus();
      return;
    }
    setDigits((prev) => {
      const next = [...prev];
      next[index] = cleanDigits;
      return next;
    });
    if (index < length - 1) refs.current[index + 1]?.focus();
  }

  return (
    <div className="otp-digit-grid" role="group" aria-label={`Kode OTP ${length} digit`}>
      <input type="hidden" name={name} value={joined} />
      {digits.map((digit, index) => (
        <input
          key={index}
          ref={(el) => {
            refs.current[index] = el;
          }}
          type="text"
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          aria-label={`Digit ${index + 1}`}
          maxLength={length}
          className="otp-digit-box"
          value={digit}
          onChange={(e) => updateAt(index, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && !digits[index] && index > 0) {
              refs.current[index - 1]?.focus();
            } else if (e.key === "ArrowLeft" && index > 0) {
              e.preventDefault();
              refs.current[index - 1]?.focus();
            } else if (e.key === "ArrowRight" && index < length - 1) {
              e.preventDefault();
              refs.current[index + 1]?.focus();
            }
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text").replace(/\D/g, "");
            if (!pasted) return;
            e.preventDefault();
            updateAt(0, pasted.slice(0, length));
          }}
        />
      ))}
    </div>
  );
}

function Challenge({ siteKey, action, setToken, retry, onRetry }) {
  const element = useRef(null);
  const [state, setState] = useState("loading");
  useEffect(() => {
    if (!siteKey) return;
    let widget;
    let cancelled = false;
    setState("loading");
    const display = () => {
      if (cancelled || !element.current || widget !== undefined) return;
      try {
        widget = window.turnstile.render(element.current, {
          sitekey: siteKey,
          action,
          theme: "light",
          callback: (tok) => {
            setState("ready");
            setToken(tok);
          },
          "expired-callback": () => setToken(""),
          "error-callback": () => {
            setToken("");
            setState("error");
          },
        });
        setState("ready");
      } catch {
        setState("error");
      }
    };
    const onError = () => {
      if (!cancelled) setState("error");
    };
    let script = document.querySelector("[data-turnstile]");
    if (window.turnstile) display();
    else {
      if (!script) {
        script = document.createElement("script");
        script.src =
          "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.dataset.turnstile = "";
        document.head.append(script);
      }
      script.addEventListener("load", display);
      script.addEventListener("error", onError);
    }
    return () => {
      cancelled = true;
      script?.removeEventListener("load", display);
      script?.removeEventListener("error", onError);
      if (widget !== undefined) window.turnstile.remove(widget);
    };
  }, [siteKey, action, setToken, retry]);
  return (
    <div className="turnstile-wrap">
      <div ref={element} />
      {siteKey && state === "loading" && (
        <small className="commerce-muted">Menyiapkan verifikasi keamanan...</small>
      )}
      {siteKey && state === "error" && (
        <small className="checkout-inline-error">
          Verifikasi keamanan gagal dimuat.{" "}
          {onRetry && (
            <button type="button" className="text-action" onClick={onRetry}>
              Muat ulang
            </button>
          )}
        </small>
      )}
    </div>
  );
}

function AdminRefundCard({ order, busy, onDecide }) {
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState("confirmed");
  const [amount, setAmount] = useState(String(order.total));
  const [reference, setReference] = useState("");
  const [copied, setCopied] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    const label =
      decision === "confirmed"
        ? `Setujui refund sebesar ${formatMoney(Number(amount))} untuk pesanan ${order.shop}?`
        : `Tolak permintaan refund untuk pesanan ${order.shop}?`;
    if (!window.confirm(label)) return;
    await onDecide({
      status: decision,
      amount: decision === "confirmed" ? Number(amount) : 0,
      reference,
    });
    setOpen(false);
  }

  return (
    <article className="checkout-store">
      <div className="address-card-head">
        <strong>
          {order.shop} · Sisa {formatMoney(order.total)}
        </strong>
        {order.created_at && (
          <small className="commerce-muted">
            {new Date(order.created_at).toLocaleDateString("id-ID")}
          </small>
        )}
      </div>
      <div className="admin-refund-meta">
        <small>
          Pembeli: <strong>{order.customer_name || "-"}</strong>{" "}
          {order.customer_email ? `(${order.customer_email})` : ""}
        </small>
        <small>
          Order: <code>{order.id}</code>
        </small>
        {order.payment_id && (
          <small>
            Payment ID: <code>{order.payment_id}</code>{" "}
            <button
              type="button"
              className="text-action"
              onClick={() => {
                navigator.clipboard?.writeText(order.payment_id).catch(() => {});
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
            >
              {copied ? "Tersalin" : "Salin"}
            </button>
          </small>
        )}
        <small>
          Metode: <strong>{order.method || "midtrans"}</strong> · Pengiriman:{" "}
          <strong>
            {shipmentLabels[order.shipment_status] ||
              order.shipment_status ||
              "Belum dikirim"}
          </strong>
          {order.awb ? ` (Resi: ${order.awb})` : ""}
        </small>
        {order.refunded_amount > 0 && (
          <small>Sudah direfund: {formatMoney(order.refunded_amount)}</small>
        )}
      </div>
      <div className="order-complaint-card">
        {order.complaint_category && (
          <small className="commerce-muted">
            Kategori: {order.complaint_category}
          </small>
        )}
        <p>{order.complaint || "Pengiriman gagal / perlu peninjauan refund."}</p>
        {Array.isArray(order.complaint_photos) &&
          order.complaint_photos.length > 0 && (
            <div className="complaint-photo-grid">
              {order.complaint_photos.map((pid) => (
                <a
                  key={pid}
                  href={`/api/checkout/orders/${order.id}/complaint-photo/${pid}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <img
                    src={`/api/checkout/orders/${order.id}/complaint-photo/${pid}`}
                    alt="Bukti komplain"
                    width="64"
                    height="64"
                    loading="lazy"
                  />
                </a>
              ))}
            </div>
          )}
      </div>
      <div className="commerce-actions">
        <button
          type="button"
          className="button button-primary button-sm"
          disabled={busy}
          onClick={() => setOpen(true)}
        >
          Tinjau &amp; putuskan
        </button>
      </div>
      {open && (
        <FormModal
          title={`Putuskan komplain · ${order.shop}`}
          onClose={() => setOpen(false)}
        >
          {Array.isArray(order.items) && order.items.length > 0 && (
            <ul className="checkout-lines" style={{ marginBottom: 12 }}>
              {order.items.map((item) => (
                <li key={item.variantId || item.id}>
                  <span>
                    {item.quantity} × {item.name}
                    {item.variant ? ` (${item.variant})` : ""}
                  </span>
                  <strong>{formatMoney(item.price * item.quantity)}</strong>
                </li>
              ))}
            </ul>
          )}
          <form className="account-form" onSubmit={handleSubmit}>
            <label>
              Keputusan
              <select
                name="status"
                value={decision}
                onChange={(e) => {
                  setDecision(e.target.value);
                  if (e.target.value === "confirmed")
                    setAmount(String(order.total));
                }}
              >
                <option value="confirmed">
                  {order.method === "wallet"
                    ? "Setujui & kembalikan dana ke Wallet"
                    : "Setujui (dana sudah dikembalikan)"}
                </option>
                <option value="rejected">Tolak refund</option>
              </select>
            </label>
            {decision === "confirmed" && (
              <label>
                Nominal refund (Rp)
                <input
                  name="amount"
                  type="number"
                  min="1"
                  max={order.total}
                  required
                  readOnly={Boolean(order.must_full_refund)}
                  value={order.must_full_refund ? String(order.total) : amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                {order.must_full_refund && (
                  <small className="commerce-muted">
                    Pengiriman gagal / pesanan batal wajib pengembalian penuh.
                  </small>
                )}
              </label>
            )}
            <label>
              {decision === "rejected"
                ? "Alasan penolakan"
                : "Referensi pengembalian"}
              <input
                name="reference"
                type="text"
                maxLength={160}
                required
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </label>
            <div className="commerce-actions">
              <button className="button button-primary" disabled={busy}>
                Catat keputusan
              </button>
              <button
                type="button"
                className="button button-outline"
                onClick={() => setOpen(false)}
              >
                Batal
              </button>
            </div>
          </form>
        </FormModal>
      )}
    </article>
  );
}

function Fulfillment({ sales, loading = false, run, submit, refresh, busy }) {
  const [statusTab, setStatusTab] = useState("all");
  const [query, setQuery] = useState("");
  const [printingId, setPrintingId] = useState(null);

  const filtered = sales.filter((order) => {
    const matchesTab =
      statusTab === "all"
        ? true
        : statusTab === "ready"
          ? !order.refund_status && !order.completed_at && !order.awb
          : statusTab === "shipping"
            ? !order.refund_status && !order.completed_at && Boolean(order.awb)
            : statusTab === "done"
              ? Boolean(order.completed_at)
              : Boolean(order.refund_status);
    if (!matchesTab) return false;
    const term = query.trim().toLocaleLowerCase("id");
    if (!term) return true;
    return (
      order.id.toLocaleLowerCase("id").includes(term) ||
      (order.awb || "").toLocaleLowerCase("id").includes(term) ||
      (order.receiver?.name || "").toLocaleLowerCase("id").includes(term) ||
      (order.items || []).some((item) =>
        item.name.toLocaleLowerCase("id").includes(term),
      )
    );
  });

  return (
    <div className="account-form">
      <div className="commerce-heading">
        <h3>Pesanan toko</h3>
        <span className="commerce-muted">{filtered.length} pesanan</span>
      </div>
      {!loading && sales.length > 0 && (
        <div className="order-toolbar">
          <label className="order-search">
            <span className="icon icon-search" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Cari ID pesanan, resi, pembeli, atau produk"
              aria-label="Cari pesanan toko"
            />
          </label>
          <nav className="order-filter-tabs" aria-label="Filter pesanan toko">
            {[
              ["all", "Semua"],
              ["ready", "Perlu diproses"],
              ["shipping", "Dikirim"],
              ["done", "Selesai"],
              ["issue", "Kendala"],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={statusTab === key}
                onClick={() => setStatusTab(key)}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
      )}
      {loading && (
        <div className="checkout-loading-card" aria-busy="true">
          <span className="sr-only" role="status">
            Pesanan sedang disiapkan
          </span>
          <span
            className="skeleton-block skeleton-line medium"
            aria-hidden="true"
          ></span>
          <span
            className="skeleton-block skeleton-line wide"
            aria-hidden="true"
          />
        </div>
      )}
      {!loading && !filtered.length && (
        <p>
          {sales.length
            ? "Tidak ada pesanan pada filter ini."
            : "Belum ada pembayaran terkonfirmasi."}
        </p>
      )}
      {!loading &&
        filtered.map((order) => (
          <article
            className={`checkout-store account-form${printingId === order.id ? " is-printing-label" : ""}`}
            key={order.id}
          >
            <div className="address-card-head">
              <strong>
                {order.shop} · {formatMoney(order.total)}
              </strong>
              {order.created_at && (
                <small className="commerce-muted">
                  {new Date(order.created_at).toLocaleString("id-ID", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </small>
              )}
            </div>
            <small>ID: {order.id}</small>
            {(order.refund_status || order.complaint) && (
              <div className="order-complaint-card">
                <strong>
                  Komplain / Refund:{" "}
                  {{
                    review: "Sedang ditinjau admin",
                    confirmed: "Refund disetujui",
                    rejected: "Komplain ditolak",
                  }[order.refund_status] || "Aktif"}
                  {order.refund_amount > 0 &&
                    ` · ${formatMoney(order.refund_amount)}`}
                </strong>
                {order.complaint_category && (
                  <small className="commerce-muted">
                    Kategori: {order.complaint_category}
                  </small>
                )}
                {order.complaint && <p>{order.complaint}</p>}
              </div>
            )}
            <div className="seller-order-items">
              <strong>Barang yang dikirim</strong>
              <ul>
                {(order.items || []).map((item) => (
                  <li key={item.variantId || item.id}>
                    {item.name}
                    {item.variant ? ` · ${item.variant}` : ""}{" "}
                    <span>× {item.quantity}</span>
                  </li>
                ))}
              </ul>
            </div>
            {order.receiver && (
              <div className="seller-order-destination">
                <strong>Alamat tujuan</strong>
                <p>
                  {order.receiver.name} · {order.receiver.phone}
                </p>
                <p>
                  {[
                    order.receiver.address,
                    order.receiver.location?.subdistrict,
                    order.receiver.location?.district,
                    order.receiver.location?.city,
                    order.receiver.location?.province,
                    order.receiver.location?.zipcode,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </p>
              </div>
            )}
            <ShipmentTracking order={order} />
            {order.seller_net !== null &&
              order.seller_net !== undefined &&
              !order.refund_status && (
                <div className="seller-net-breakdown">
                  <p>
                    <span>Total dibayar pembeli</span>
                    <span>{formatMoney(order.total)}</span>
                  </p>
                  {order.shipping_cost > 0 && (
                    <p>
                      <span>Ongkos kirim</span>
                      <span>−{formatMoney(order.shipping_cost)}</span>
                    </p>
                  )}
                  <p>
                    <span>Biaya layanan platform (5%)</span>
                    <span>
                      −
                      {formatMoney(
                        Math.max(
                          0,
                          order.total -
                            (order.shipping_cost || 0) -
                            order.seller_net,
                        ),
                      )}
                    </span>
                  </p>
                  <p>
                    <strong>
                      {order.completed_at
                        ? "Hasil penjualan bersih"
                        : "Estimasi hasil penjualan (tertahan)"}
                    </strong>
                    <strong>{formatMoney(order.seller_net)}</strong>
                  </p>
                </div>
              )}
            <div className="commerce-actions no-print">
              <button
                type="button"
                className="button button-outline button-sm"
                onClick={() => {
                  setPrintingId(order.id);
                  requestAnimationFrame(() => {
                    window.print();
                    setPrintingId(null);
                  });
                }}
              >
                Cetak label
              </button>
              {!order.completed_at &&
                order.shipment_status !== "delivered" &&
                (order.shipment_id ||
                  !["review", "confirmed"].includes(order.refund_status)) && (
                  <button
                    type="button"
                    className="button button-outline"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await api("/checkout/shipments/" + order.id, {});
                        await refresh();
                      })
                    }
                  >
                    {order.shipment_id ? "Perbarui status kirim" : "Buat resi"}
                  </button>
                )}
            </div>
            {!order.refund_status && order.shipment_status !== "delivered" && (
              <details>
                <summary>Laporkan kendala pengiriman</summary>
                <form
                  className="account-form"
                  onSubmit={submit(async (data) => {
                    await api(
                      "/checkout/seller-orders/" + order.id + "/problem",
                      data,
                    );
                    await refresh();
                  })}
                >
                  {input("message", "Alasan kendala", "text", {
                    minLength: 10,
                    maxLength: 600,
                  })}
                  <button className="button button-outline" disabled={busy}>
                    Kirim laporan
                  </button>
                </form>
              </details>
            )}
          </article>
        ))}
    </div>
  );
}

function CategoryAdminPanel() {
  const [items, setItems] = useState([]);
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [modal, setModal] = useState(null);

  const load = () =>
    api("/catalog/categories").then(({ categories: list }) => {
      setItems(list || []);
      setLoaded(true);
    });

  useEffect(() => {
    load().catch((error) => {
      setLoaded(true);
      setMessage(error.message);
    });
  }, []);

  async function runAction(work) {
    setBusy(true);
    setMessage("");
    try {
      await work();
      await load();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="account-card commerce-panel">
      <div className="commerce-heading">
        <div>
          <h3>Kelola kategori {loaded && `(${items.length})`}</h3>
          <small className="commerce-muted">
            Kategori utama terkurasi untuk filter katalog dan editor produk.
          </small>
        </div>
        <div className="commerce-actions">
          {items.length > 0 && (
            <button
              type="button"
              className="button button-outline button-sm"
              onClick={() => setModal({ kind: "merge", from: "" })}
            >
              Gabung / Ganti nama
            </button>
          )}
          <button
            type="button"
            className="button button-primary button-sm"
            onClick={() => setModal({ kind: "add" })}
          >
            + Tambah kategori
          </button>
        </div>
      </div>
      {message && (
        <p className="commerce-message" role="status">
          {message}
        </p>
      )}
      <input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Cari nama kategori..."
        aria-label="Cari kategori"
      />
      <ul className="checkout-lines">
        {items
          .filter((item) =>
            item.name
              .toLocaleLowerCase("id")
              .includes(search.trim().toLocaleLowerCase("id")),
          )
          .map((item) => (
            <li key={item.name}>
              <span>
                <strong>{item.name}</strong> · {item.count} produk
              </span>
              <div className="commerce-actions">
                <button
                  type="button"
                  className="text-action"
                  disabled={busy}
                  onClick={() => setModal({ kind: "merge", from: item.name })}
                >
                  Edit / Gabung
                </button>
                {item.count === 0 && (
                  <button
                    type="button"
                    className="text-action"
                    disabled={busy}
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Hapus kategori kosong "${item.name}"?`,
                        )
                      )
                        return;
                      runAction(async () => {
                        await api("/categories/admin/delete", {
                          name: item.name,
                        });
                        setMessage(`Kategori "${item.name}" dihapus.`);
                      });
                    }}
                  >
                    Hapus
                  </button>
                )}
              </div>
            </li>
          ))}
      </ul>
      {modal?.kind === "add" && (
        <FormModal title="Tambah kategori baru" onClose={() => setModal(null)}>
          <form
            className="account-form"
            onSubmit={(event) => {
              event.preventDefault();
              const name = new FormData(event.currentTarget).get("name");
              runAction(async () => {
                const created = await api("/categories", { name });
                setModal(null);
                setMessage(`Kategori "${created.name}" tersedia.`);
              });
            }}
          >
            {input("name", "Nama kategori baru", "text", {
              minLength: 3,
              maxLength: 35,
              placeholder: "Contoh: Kamera & Foto",
            })}
            <div className="commerce-actions">
              <button className="button button-primary" disabled={busy}>
                Simpan kategori
              </button>
              <button
                type="button"
                className="button button-outline"
                onClick={() => setModal(null)}
              >
                Batal
              </button>
            </div>
          </form>
        </FormModal>
      )}
      {modal?.kind === "merge" && (
        <FormModal
          title="Ganti nama atau gabung kategori"
          onClose={() => setModal(null)}
        >
          <form
            className="account-form"
            onSubmit={(event) => {
              event.preventDefault();
              const fields = Object.fromEntries(
                new FormData(event.currentTarget),
              );
              if (
                !window.confirm(
                  `Gabungkan semua produk dari "${fields.from}" ke "${fields.to}"?`,
                )
              )
                return;
              runAction(async () => {
                const result = await api("/categories/admin/merge", fields);
                setModal(null);
                setMessage(
                  `Kategori "${result.from}" digabung ke "${result.to}" (${result.moved} produk diperbarui).`,
                );
              });
            }}
          >
            <label>
              Kategori asal
              <select name="from" required defaultValue={modal.from || ""}>
                <option value="">Pilih kategori asal</option>
                {items.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name} ({item.count})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Kategori tujuan / nama baru
              <input
                name="to"
                required
                list="admin-category-targets"
                minLength="3"
                maxLength="35"
                placeholder="Pilih kategori yang ada atau ketik nama baru"
              />
              <datalist id="admin-category-targets">
                {items.map((item) => (
                  <option key={item.name} value={item.name} />
                ))}
              </datalist>
            </label>
            <div className="commerce-actions">
              <button className="button button-primary" disabled={busy}>
                Simpan perubahan
              </button>
              <button
                type="button"
                className="button button-outline"
                onClick={() => setModal(null)}
              >
                Batal
              </button>
            </div>
          </form>
        </FormModal>
      )}
    </section>
  );
}

function VoucherPanel({ products = [] }) {
  const [vouchers, setVouchers] = useState([]);
  const [categoryOptions, setCategoryOptions] = useState(fallbackCategories);
  const [kind, setKind] = useState("fixed");
  const [modalOpen, setModalOpen] = useState(false);
  const [copiedCode, setCopiedCode] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () =>
    api("/vouchers").then((data) => setVouchers(Array.isArray(data?.vouchers) ? data.vouchers : []));
  useEffect(() => {
    load().catch((error) => setStatus(error.message));
    api("/catalog/categories")
      .then(({ categories: list }) => {
        if (Array.isArray(list) && list.length)
          setCategoryOptions(list.map(({ name }) => name));
      })
      .catch(() => {});
  }, []);
  async function update(work) {
    setBusy(true);
    setStatus("");
    try {
      await work();
      await load();
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }
  function voucherState(voucher) {
    const now = Date.now();
    if (!voucher.active) return "Nonaktif";
    if (voucher.used_count >= voucher.quota) return "Kuota habis";
    if (voucher.starts_at && new Date(voucher.starts_at).getTime() > now)
      return "Terjadwal";
    if (voucher.ends_at && new Date(voucher.ends_at).getTime() < now)
      return "Kedaluwarsa";
    return "Aktif";
  }
  return (
    <section className="account-card commerce-panel">
      <div className="commerce-heading">
        <div>
          <h3>Kelola voucher</h3>
          <small className="commerce-muted">{vouchers.length} voucher terdaftar</small>
        </div>
        <button
          type="button"
          className="button button-primary button-sm"
          onClick={() => {
            setKind("fixed");
            setModalOpen(true);
          }}
        >
          + Tambah voucher
        </button>
      </div>
      {status && (
        <p className="commerce-message" role="status">
          {status}
        </p>
      )}
      {vouchers.length === 0 ? (
        <p className="commerce-muted">Belum ada voucher dibuat.</p>
      ) : (
        <ul className="checkout-lines">
          {vouchers.map((voucher) => {
            const stateLabel = voucherState(voucher);
            return (
              <li key={voucher.code}>
                <div>
                  <strong>{voucher.code}</strong> ·{" "}
                  {voucher.kind === "fixed"
                    ? formatMoney(voucher.value)
                    : voucher.value + "%"}{" "}
                  ·{" "}
                  <span
                    className="commerce-badge"
                    data-active={stateLabel === "Aktif"}
                  >
                    {stateLabel}
                  </span>
                  <small className="commerce-muted" style={{ display: "block" }}>
                    Terpakai {voucher.used_count || 0}/{voucher.quota}
                    {voucher.product_name
                      ? ` · Produk: ${voucher.product_name}`
                      : voucher.category
                        ? ` · Kategori: ${voucher.category}`
                        : ""}
                    {voucher.ends_at
                      ? ` · s.d. ${new Date(voucher.ends_at).toLocaleDateString("id-ID")}`
                      : ""}
                  </small>
                </div>
                <div className="commerce-actions">
                  <button
                    type="button"
                    className="text-action"
                    onClick={() => {
                      navigator.clipboard?.writeText(voucher.code).catch(() => {});
                      setCopiedCode(voucher.code);
                      setTimeout(() => setCopiedCode(""), 1800);
                    }}
                  >
                    {copiedCode === voucher.code ? "Tersalin" : "Salin"}
                  </button>
                  {voucher.active && (
                    <button
                      type="button"
                      className="text-action"
                      disabled={busy}
                      onClick={() =>
                        update(() =>
                          api("/vouchers/" + voucher.code + "/disable", {}),
                        )
                      }
                    >
                      Nonaktifkan
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {modalOpen && (
        <FormModal
          title="Tambah voucher baru"
          wide
          onClose={() => setModalOpen(false)}
        >
          <form
            className="account-form"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const {
                code,
                value,
                minimum,
                maxDiscount,
                quota,
                perCustomer,
                startsAt,
                endsAt,
                category,
                productId,
              } = Object.fromEntries(new FormData(form));
              update(async () => {
                await api("/vouchers", {
                  code,
                  kind,
                  value: Number(value),
                  minimum: Number(minimum),
                  maxDiscount: kind === "percent" ? Number(maxDiscount || 0) : 0,
                  quota: Number(quota),
                  perCustomer: Number(perCustomer),
                  category,
                  productId: productId ? Number(productId) : null,
                  startsAt: new Date(startsAt).toISOString(),
                  endsAt: new Date(endsAt).toISOString(),
                });
                setModalOpen(false);
                setKind("fixed");
                setStatus("Voucher baru berhasil dibuat.");
              });
            }}
          >
            {input("code", "Kode voucher", "text", {
              pattern: "[A-Za-z0-9_\\-]{3,25}",
              placeholder: "Contoh: HEMAT20",
            })}
            <label>
              Jenis diskon
              <select
                name="kind"
                value={kind}
                onChange={(event) => setKind(event.target.value)}
              >
                <option value="fixed">Potongan rupiah</option>
                <option value="percent">Persentase</option>
              </select>
            </label>
            {input(
              "value",
              kind === "percent" ? "Persentase diskon (%)" : "Nilai potongan (Rp)",
              "number",
              {
                min: 1,
                max: kind === "percent" ? 99 : undefined,
              },
            )}
            {input("minimum", "Minimum belanja (Rp)", "number", {
              min: 0,
              defaultValue: 0,
            })}
            {kind === "percent" &&
              input(
                "maxDiscount",
                "Maksimum diskon (Rp), isi 0 jika tanpa batas",
                "number",
                { min: 0, defaultValue: 0 },
              )}
            {input("quota", "Kuota voucher", "number", {
              min: 1,
              defaultValue: 100,
            })}
            {input("perCustomer", "Kuota per pembeli", "number", {
              min: 1,
              defaultValue: 1,
            })}
            <label>
              Kategori
              <select name="category">
                <option value="">Semua kategori</option>
                {categoryOptions.map((category) => (
                  <option key={category}>{category}</option>
                ))}
              </select>
            </label>
            {products.length > 0 ? (
              <label>
                Produk spesifik (opsional)
                <select name="productId" defaultValue="">
                  <option value="">Semua produk</option>
                  {products
                    .filter((p) => p.published)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
            ) : (
              input("productId", "ID produk (opsional)", "number", {
                min: 1,
                required: false,
              })
            )}
            {input("startsAt", "Mulai berlaku", "datetime-local")}
            {input("endsAt", "Akhir masa berlaku", "datetime-local")}
            <div className="commerce-actions">
              <button className="button button-primary" disabled={busy}>
                Simpan voucher
              </button>
              <button
                type="button"
                className="button button-outline"
                onClick={() => setModalOpen(false)}
              >
                Batal
              </button>
            </div>
          </form>
        </FormModal>
      )}
    </section>
  );
}

function useChatScroll(threadId, latestMessageId) {
  const ref = useRef(null);
  const follow = useRef(true);
  function scrollToLatest() {
    follow.current = true;
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }
  useLayoutEffect(() => {
    scrollToLatest();
  }, [threadId]);
  useLayoutEffect(() => {
    if (follow.current) scrollToLatest();
  }, [latestMessageId]);
  function onScroll({ currentTarget: list }) {
    follow.current =
      list.scrollHeight - list.clientHeight - list.scrollTop <= 32;
  }
  return { ref, onScroll, scrollToLatest };
}

function submitChatOnEnter(event) {
  if (
    event.key !== "Enter" ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229
  )
    return;
  event.preventDefault();
  if (
    !event.repeat &&
    !event.currentTarget.readOnly &&
    event.currentTarget.value.trim()
  )
    event.currentTarget.form.requestSubmit();
}

function OrderComplaintForm({ orderId, busy, onSubmitted }) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState("Barang rusak / cacat");
  const [message, setMessage] = useState("");
  const [photoIds, setPhotoIds] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function uploadPhotos(event) {
    const files = [...(event.target.files || [])].slice(0, 4 - photoIds.length);
    event.target.value = "";
    if (!files.length) return;
    setUploading(true);
    setError("");
    try {
      const added = [];
      for (const file of files) {
        const res = await fetch(
          `/api/checkout/orders/${encodeURIComponent(orderId)}/complaint-photo`,
          {
            method: "PUT",
            headers: { "Content-Type": file.type || "image/jpeg" },
            body: file,
          },
        );
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.id) {
          throw new Error(body?.error || "Foto bukti gagal diunggah.");
        }
        added.push(body.id);
      }
      setPhotoIds((prev) => [...prev, ...added].slice(0, 4));
    } catch (err) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (message.trim().length < 10) {
      setError("Jelaskan kendala minimal 10 karakter.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await api(`/checkout/orders/${encodeURIComponent(orderId)}/complaint`, {
        category,
        message: message.trim(),
        photoIds,
      });
      setOpen(false);
      await onSubmitted();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="button button-outline"
        disabled={busy}
        onClick={() => setOpen(true)}
      >
        Ajukan komplain
      </button>
    );
  }
  return (
    <form className="account-form complaint-form-box" onSubmit={handleSubmit}>
      <h4>Ajukan komplain pesanan</h4>
      <label>
        Jenis kendala
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          disabled={submitting}
        >
          <option value="Barang rusak / cacat">Barang rusak / cacat</option>
          <option value="Barang tidak sesuai pesanan">
            Barang tidak sesuai pesanan
          </option>
          <option value="Barang kurang / tidak lengkap">
            Barang kurang / tidak lengkap
          </option>
          <option value="Paket belum diterima">Paket belum diterima</option>
          <option value="Lainnya">Lainnya</option>
        </select>
      </label>
      <label>
        Penjelasan kendala
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          minLength={10}
          maxLength={600}
          rows={3}
          placeholder="Ceritakan kondisi paket atau barang yang diterima..."
          required
          disabled={submitting}
        />
      </label>
      <div className="complaint-upload-row">
        <label className="button button-outline">
          {uploading
            ? "Mengunggah foto..."
            : `Unggah foto bukti (${photoIds.length}/4)`}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            hidden
            disabled={uploading || submitting || photoIds.length >= 4}
            onChange={uploadPhotos}
          />
        </label>
        <small className="commerce-muted">Opsional, maks. 4 foto JPG/PNG/WebP.</small>
      </div>
      {photoIds.length > 0 && (
        <div className="complaint-photo-grid">
          {photoIds.map((pid) => (
            <div key={pid} className="complaint-photo-item">
              <img
                src={`/api/checkout/orders/${orderId}/complaint-photo/${pid}`}
                alt="Foto bukti"
                width="64"
                height="64"
              />
              <button
                type="button"
                aria-label="Hapus foto"
                onClick={() =>
                  setPhotoIds((prev) => prev.filter((id) => id !== pid))
                }
              >
                &times;
              </button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="checkout-inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="account-actions">
        <button
          className="button button-primary"
          disabled={busy || submitting || uploading}
        >
          {submitting ? "Mengirim..." : "Kirim komplain"}
        </button>
        <button
          type="button"
          className="text-action"
          disabled={submitting}
          onClick={() => setOpen(false)}
        >
          Batal
        </button>
      </div>
    </form>
  );
}

function CustomerSupportChat() {
  const [thread, setThread] = useState({ conversation: null, messages: [] });
  const [history, setHistory] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [recentOrders, setRecentOrders] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [message, setMessage] = useState("");
  const [pendingMessage, setPendingMessage] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [startNew, setStartNew] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const conversation = startNew ? null : thread.conversation;
  const messages = conversation ? thread.messages : [];
  const { ref, onScroll, scrollToLatest } = useChatScroll(
    conversation?.id,
    pendingMessage ? "pending" : messages.at(-1)?.id,
  );
  const load = () =>
    api("/support/chats")
      .then((data) => {
        setThread({
          conversation: data?.conversation || null,
          messages: Array.isArray(data?.messages) ? data.messages : [],
        });
        setLoaded(true);
      })
      .catch((error) => {
        setLoaded(true);
        throw error;
      });
  useEffect(() => {
    load().catch((error) => setStatus(error.message));
    api("/checkout/orders")
      .then(({ orders }) => setRecentOrders((orders || []).slice(0, 15)))
      .catch(() => {});
    const timer = setInterval(() => {
      if (!document.hidden) load().catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, []);
  async function loadHistory() {
    if (showHistory) {
      setShowHistory(false);
      return;
    }
    try {
      const { conversations } = await api("/support/chats/history");
      setHistory(conversations || []);
      setShowHistory(true);
    } catch (error) {
      setStatus(error.message);
    }
  }
  async function openHistoryThread(id) {
    setBusy(true);
    try {
      const data = await api("/support/chats/" + encodeURIComponent(id));
      setThread(data);
      setStartNew(false);
      setShowHistory(false);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }
  async function send(event) {
    event.preventDefault();
    const text = message.trim();
    if (busy || !text) return;
    scrollToLatest();
    setBusy(true);
    setStatus("");
    setPendingMessage(text);
    setMessage("");
    try {
      const result = await api("/support/chats", {
        message: text,
        ...(selectedOrderId && !conversation ? { orderId: selectedOrderId } : {}),
      });
      scrollToLatest();
      setThread(result);
      setStartNew(false);
      setSelectedOrderId("");
    } catch (error) {
      setMessage(text);
      setStatus(error.message);
    } finally {
      setPendingMessage("");
      setBusy(false);
    }
  }
  async function action(path, success) {
    setBusy(true);
    setStatus("");
    try {
      setThread(await api(path, {}));
      if (success) setStatus(success);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }
  const stateText = {
    ai: "Asisten otomatis siap membantu",
    waiting: "Menunggu admin menerima chat",
    active: `Dilayani${conversation?.admin_name ? " oleh " + conversation.admin_name : " oleh admin"}`,
    closed: "Chat selesai",
  };
  return (
    <section className="account-card chat-panel">
      <header className="chat-heading">
        <div>
          <h2>Customer service</h2>
          {loaded ? (
            <p>
              {conversation
                ? stateText[conversation.state]
                : "Tanyakan hal yang ingin kamu ketahui."}
            </p>
          ) : (
            <span
              className="skeleton-block skeleton-line medium"
              aria-hidden="true"
            ></span>
          )}
          {conversation?.order_id && (
            <small className="commerce-muted">
              Terkait pesanan {conversation.order_shop || conversation.order_id.slice(0, 8)}
            </small>
          )}
        </div>
        <div className="checkout-inline-actions">
          <button
            className="text-action"
            type="button"
            onClick={loadHistory}
          >
            {showHistory ? "Tutup riwayat" : "Riwayat chat"}
          </button>
          {conversation?.state === "closed" && (
            <button
              className="button button-outline"
              type="button"
              onClick={() => setStartNew(true)}
            >
              Chat baru
            </button>
          )}
          {conversation && conversation.state !== "closed" && (
            <button
              className="text-action"
              type="button"
              disabled={busy}
              onClick={() => setConfirmClose(true)}
            >
              Tutup chat
            </button>
          )}
        </div>
      </header>
      {confirmClose && conversation && (
        <FormModal
          title="Tutup percakapan bantuan?"
          onClose={() => setConfirmClose(false)}
        >
          <p className="commerce-muted" style={{ marginTop: 0 }}>
            Kamu tetap bisa melihat riwayat percakapan ini atau memulai chat
            baru kapan saja.
          </p>
          <div className="commerce-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={busy}
              onClick={async () => {
                setConfirmClose(false);
                await action(
                  `/support/chats/${conversation.id}/close`,
                  "Chat ditutup.",
                );
              }}
            >
              Ya, tutup chat
            </button>
            <button
              type="button"
              className="button button-outline"
              onClick={() => setConfirmClose(false)}
            >
              Batal
            </button>
          </div>
        </FormModal>
      )}
      {showHistory && (
        <div className="chat-history-list">
          {history.length === 0 ? (
            <small className="commerce-muted">Belum ada riwayat chat.</small>
          ) : (
            history.map((item) => (
              <button
                key={item.id}
                type="button"
                className="chat-history-item"
                onClick={() => openHistoryThread(item.id)}
              >
                <strong>
                  {item.order_shop ? `Pesanan ${item.order_shop}` : "Percakapan bantuan"}{" "}
                  · {item.state === "closed" ? "Selesai" : "Aktif"}
                </strong>
                <small>{item.last_message || "Tidak ada pesan"}</small>
              </button>
            ))
          )}
        </div>
      )}
      {!loaded && (
        <div className="chat-loading-skeleton" aria-busy="true">
          <span className="sr-only" role="status">
            Chat sedang dimuat
          </span>
          <div className="chat-loading-bubble" aria-hidden="true">
            <span className="skeleton-block skeleton-line medium"></span>
            <span className="skeleton-block skeleton-line wide"></span>
          </div>
          <div className="chat-loading-bubble" aria-hidden="true">
            <span className="skeleton-block skeleton-line short"></span>
            <span className="skeleton-block skeleton-line medium"></span>
          </div>
        </div>
      )}
      {(conversation || pendingMessage) && (
        <div
          className="chat-messages customer-view"
          ref={ref}
          onScroll={onScroll}
          aria-live="polite"
        >
          {messages.map((item) => (
            <article
              key={item.id}
              className={`chat-message from-${item.sender_type}`}
            >
              <small>
                {item.sender_type === "customer"
                  ? "Kamu"
                  : item.sender_type === "ai"
                    ? "Asisten Lapak Serba Ada"
                    : item.sender_type === "admin"
                      ? item.sender_name || "Customer service"
                      : "Info"}
              </small>
              <p>{item.message}</p>
              <time>
                {new Date(item.created_at).toLocaleString("id-ID", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </time>
            </article>
          ))}
          {pendingMessage && (
            <>
              <article className="chat-message from-customer is-optimistic">
                <small>Kamu</small>
                <p>{pendingMessage}</p>
                <time>Mengirim...</time>
              </article>
              {(!conversation || conversation.state === "ai") && (
                <article className="chat-message from-ai is-typing">
                  <small>Asisten Lapak Serba Ada</small>
                  <p>Sedang mengetik jawaban...</p>
                </article>
              )}
            </>
          )}
        </div>
      )}
      {loaded && (!conversation || conversation.state !== "closed") && (
        <>
          {!conversation && recentOrders.length > 0 && (
            <label className="chat-order-picker">
              <span>Tautkan pesanan (opsional)</span>
              <select
                value={selectedOrderId}
                disabled={busy}
                onChange={(e) => setSelectedOrderId(e.target.value)}
              >
                <option value="">Pertanyaan umum</option>
                {recentOrders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.shop} · {formatMoney(o.total)} ·{" "}
                    {new Date(o.created_at).toLocaleDateString("id-ID")}
                  </option>
                ))}
              </select>
            </label>
          )}
          <form className="chat-composer" onSubmit={send}>
            <label className="sr-only" htmlFor="customer-chat-message">
              Pesan
            </label>
            <textarea
              id="customer-chat-message"
              value={message}
              maxLength={2000}
              rows={2}
              placeholder="Tulis pesan..."
              readOnly={busy}
              onKeyDown={submitChatOnEnter}
              onChange={(event) => setMessage(event.target.value)}
              required
            />
            <button
              className="button button-primary"
              disabled={busy || !message.trim()}
            >
              {busy ? "Mengirim..." : "Kirim"}
            </button>
          </form>
        </>
      )}
      {(!conversation || conversation.state === "ai") && (
        <small className="support-hint">
          Asisten AI menjawab pertanyaan umum. Jangan kirim kata sandi, OTP,
          atau data pribadi.
        </small>
      )}
      {conversation?.state === "ai" && (
        <button
          className="button button-outline"
          type="button"
          disabled={busy}
          onClick={() =>
            action(
              `/support/chats/${conversation.id}/escalate`,
              "Permintaan terkirim. Admin akan bergabung di chat ini.",
            )
          }
        >
          Hubungi customer service
        </button>
      )}
      <p role="status">{status}</p>
    </section>
  );
}

function AdminSupportChat({ userId }) {
  const [conversations, setConversations] = useState([]);
  const [thread, setThread] = useState(null);
  const [selected, setSelected] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [threadLoading, setThreadLoading] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const conversation =
    thread?.conversation?.id === selected ? thread.conversation : null;
  const { ref, onScroll, scrollToLatest } = useChatScroll(
    conversation?.id,
    conversation ? thread.messages.at(-1)?.id : undefined,
  );
  const loadQueue = () =>
    api("/support/chats?queue=1")
      .then(({ conversations: rows }) => {
        setConversations(rows);
        setQueueLoaded(true);
      })
      .catch((error) => {
        setQueueLoaded(true);
        throw error;
      });
  useEffect(() => {
    loadQueue().catch((error) => setStatus(error.message));
    const timer = setInterval(() => loadQueue().catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    const loadThread = () =>
      api("/support/chats/" + selected).then((data) => {
        if (active) setThread(data);
      });
    setThread(null);
    setThreadLoading(true);
    loadThread()
      .catch((error) => {
        if (active) setStatus(error.message);
      })
      .finally(() => {
        if (active) setThreadLoading(false);
      });
    const timer = setInterval(() => loadThread().catch(() => {}), 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selected]);
  async function action(path) {
    setBusy(true);
    setStatus("");
    try {
      setThread(await api(path, {}));
      await loadQueue();
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }
  async function send(event) {
    event.preventDefault();
    if (busy || !message.trim() || !conversation) return;
    scrollToLatest();
    setBusy(true);
    setStatus("");
    try {
      const result = await api(`/support/chats/${selected}/messages`, {
        message,
      });
      scrollToLatest();
      setThread(result);
      setMessage("");
      await loadQueue();
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="account-card chat-admin">
      <h2>Inbox customer service</h2>
      <div className="chat-admin-layout">
        <nav className="chat-queue" aria-label="Daftar chat">
          {!queueLoaded && (
            <div className="chat-queue-skeleton" aria-busy="true">
              <span className="sr-only" role="status">
                Daftar chat sedang disiapkan
              </span>
              {[1, 2, 3].map((item) => (
                <div key={item} aria-hidden="true">
                  <span className="skeleton-block skeleton-line medium"></span>
                  <span className="skeleton-block skeleton-line wide"></span>
                </div>
              ))}
            </div>
          )}
          {queueLoaded && !conversations.length && (
            <p>Belum ada chat yang menunggu atau sedang dilayani.</p>
          )}
          {conversations.map((item) => (
            <button
              type="button"
              key={item.id}
              disabled={busy}
              className={selected === item.id ? "is-selected" : ""}
              onClick={() => setSelected(item.id)}
            >
              <strong>{item.customer_name}</strong>
              <small>
                {item.state === "waiting"
                  ? "Menunggu admin"
                  : `Dilayani ${item.admin_name || "admin"}`}
              </small>
              <span>{item.last_message}</span>
            </button>
          ))}
        </nav>
        <div className="chat-admin-thread">
          {threadLoading && (
            <div className="chat-loading-skeleton" aria-busy="true">
              <span className="sr-only" role="status">
                Percakapan sedang dimuat
              </span>
              <div className="chat-loading-bubble" aria-hidden="true">
                <span className="skeleton-block skeleton-line medium"></span>
                <span className="skeleton-block skeleton-line wide"></span>
              </div>
              <div className="chat-loading-bubble" aria-hidden="true">
                <span className="skeleton-block skeleton-line short"></span>
                <span className="skeleton-block skeleton-line medium"></span>
              </div>
            </div>
          )}
          {!conversation && !threadLoading && (
            <p>Pilih chat untuk melihat percakapan.</p>
          )}
          {conversation && (
            <>
              <header className="chat-heading">
                <div>
                  <strong>{conversation.customer_name}</strong>
                  <p>
                    {conversation.customer_email} ·{" "}
                    {conversation.state === "waiting"
                      ? "Menunggu admin"
                      : `Dilayani ${conversation.admin_name || "admin"}`}
                  </p>
                </div>
              </header>
              <div
                className="chat-messages admin-view"
                ref={ref}
                onScroll={onScroll}
                aria-live="polite"
              >
                {thread.messages.map((item) => (
                  <article
                    key={item.id}
                    className={`chat-message from-${item.sender_type}`}
                  >
                    <small>
                      {item.sender_type === "customer"
                        ? conversation.customer_name
                        : item.sender_type === "ai"
                          ? "Asisten Lapak Serba Ada"
                          : item.sender_type === "admin"
                            ? item.sender_name || "Admin"
                            : "Info"}
                    </small>
                    <p>{item.message}</p>
                    <time>
                      {new Date(item.created_at).toLocaleString("id-ID", {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </time>
                  </article>
                ))}
              </div>
              {conversation.state === "waiting" && (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    action(`/support/chats/${conversation.id}/accept`)
                  }
                >
                  Terima dan layani chat
                </button>
              )}
              {conversation.state === "active" && (
                <>
                  {conversation.assigned_admin === userId && (
                    <>
                      <form className="chat-composer" onSubmit={send}>
                        <label className="sr-only" htmlFor="admin-chat-message">
                          Balasan
                        </label>
                        <textarea
                          id="admin-chat-message"
                          value={message}
                          maxLength={2000}
                          rows={2}
                          placeholder="Balas pelanggan..."
                          readOnly={busy}
                          onKeyDown={submitChatOnEnter}
                          onChange={(event) => setMessage(event.target.value)}
                          required
                        />
                        <button
                          className="button button-primary"
                          disabled={busy || !message.trim()}
                        >
                          Kirim
                        </button>
                      </form>
                      <button
                        className="text-action"
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmClose(true)}
                      >
                        Tutup chat
                      </button>
                      {confirmClose && (
                        <FormModal
                          title="Tutup percakapan pelanggan?"
                          onClose={() => setConfirmClose(false)}
                        >
                          <p className="commerce-muted" style={{ marginTop: 0 }}>
                            Percakapan ini akan ditandai selesai dan dipindahkan
                            dari antrean aktif.
                          </p>
                          <div className="commerce-actions">
                            <button
                              type="button"
                              className="button button-primary"
                              disabled={busy}
                              onClick={async () => {
                                setConfirmClose(false);
                                await action(
                                  `/support/chats/${conversation.id}/close`,
                                );
                              }}
                            >
                              Ya, tutup chat
                            </button>
                            <button
                              type="button"
                              className="button button-outline"
                              onClick={() => setConfirmClose(false)}
                            >
                              Batal
                            </button>
                          </div>
                        </FormModal>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
      <p role="status">{status}</p>
    </section>
  );
}

function SupportFaqManager() {
  const [faqs, setFaqs] = useState([]);
  const [modalFaq, setModalFaq] = useState(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const loadFaq = () =>
    api("/support/faq").then(({ faqs }) => setFaqs(Array.isArray(faqs) ? faqs : []));
  useEffect(() => {
    loadFaq().catch((error) => setStatus(error.message));
  }, []);
  async function update(work) {
    setBusy(true);
    setStatus("");
    try {
      await work();
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }
  function submit(event, work) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    update(async () => {
      await work(data);
    });
  }
  return (
    <section className="account-card commerce-panel">
      <div className="commerce-heading">
        <div>
          <h3>Kelola FAQ ({faqs.length}/30)</h3>
          <small className="commerce-muted">
            Pertanyaan umum di halaman Bantuan &amp; jawaban otomatis.
          </small>
        </div>
        <button
          type="button"
          className="button button-primary button-sm"
          onClick={() => setModalFaq({})}
        >
          + Tambah FAQ
        </button>
      </div>
      {status && (
        <p className="commerce-message" role="status">
          {status}
        </p>
      )}
      <ul className="checkout-lines">
        {faqs.map((row) => (
          <li key={row.id}>
            <span>
              {row.question}
              {row.active ? "" : " (nonaktif)"}
            </span>
            <div className="commerce-actions">
              <button
                className="text-action"
                type="button"
                onClick={() => setModalFaq(row)}
              >
                Edit
              </button>
              {!row.active && (
                <button
                  className="text-action"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm("Hapus FAQ nonaktif ini?")) return;
                    update(async () => {
                      await api(`/support/faq/${row.id}`, {
                        method: "DELETE",
                      });
                      await loadFaq();
                    });
                  }}
                >
                  Hapus
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {modalFaq && (
        <FormModal
          title={modalFaq.id ? "Edit FAQ" : "Tambah FAQ baru"}
          onClose={() => setModalFaq(null)}
        >
          <form
            className="account-form"
            key={modalFaq.id || "new-faq"}
            onSubmit={(event) =>
              submit(event, async (data) => {
                await api("/support/faq", {
                  ...data,
                  id: modalFaq.id,
                  active: data.active === "on",
                });
                await loadFaq();
                setModalFaq(null);
                setStatus("FAQ disimpan.");
              })
            }
          >
            {input("question", "Pertanyaan FAQ", "text", {
              maxLength: 300,
              defaultValue: modalFaq.question,
            })}
            <label>
              Jawaban FAQ
              <textarea
                name="answer"
                maxLength="1000"
                rows="4"
                required
                defaultValue={modalFaq.answer}
              />
            </label>
            <label className="check-field">
              <input
                type="checkbox"
                name="active"
                defaultChecked={modalFaq.active ?? true}
              />{" "}
              Aktif
            </label>
            <div className="commerce-actions">
              <button className="button button-primary" disabled={busy}>
                Simpan FAQ
              </button>
              <button
                type="button"
                className="button button-outline"
                onClick={() => setModalFaq(null)}
              >
                Batal
              </button>
            </div>
          </form>
        </FormModal>
      )}
    </section>
  );
}

function SupportPanel({ queue = false, userId, isGuest = false }) {
  const [faqs, setFaqs] = useState(null);
  const [faqQuery, setFaqQuery] = useState("");
  const [faqError, setFaqError] = useState("");
  useEffect(() => {
    if (queue) return;
    api("/support/help-topics")
      .then(({ faqs }) => setFaqs(Array.isArray(faqs) ? faqs : []))
      .catch((error) => setFaqError(error.message));
  }, [queue]);
  const term = faqQuery.trim().toLowerCase();
  const filteredFaqs =
    faqs && term
      ? faqs.filter(
          (f) =>
            f.question.toLowerCase().includes(term) ||
            f.answer.toLowerCase().includes(term),
        )
      : faqs;
  return queue ? (
    <div className="commerce-stack">
      <section className="account-card commerce-panel">
        <h3>Inbox customer service</h3>
        <AdminSupportChat userId={userId} />
      </section>
      <SupportFaqManager />
    </div>
  ) : (
    <div className="commerce-stack">
      <section className="account-card support-home">
        <div>
          <h2>Pusat Bantuan &amp; Live Chat</h2>
          <p>
            Hubungi tim customer service kami secara langsung atau cari jawaban
            cepat di daftar pertanyaan umum.
          </p>
        </div>
        {isGuest && (
          <a
            className="button button-primary"
            href={"/users/login?next=" + encodeURIComponent("/bantuan")}
          >
            Masuk untuk mulai chat
          </a>
        )}
      </section>
      {!isGuest && (
        <div id="help-chat">
          <CustomerSupportChat />
        </div>
      )}
      <section className="account-card help-faq">
        <div className="address-heading">
          <h2>Pertanyaan umum</h2>
          <input
            type="search"
            className="faq-search-input"
            placeholder="Cari topik bantuan..."
            aria-label="Cari pertanyaan umum"
            value={faqQuery}
            onChange={(e) => setFaqQuery(e.target.value)}
          />
        </div>
        {faqError ? (
          <p role="alert">{faqError}</p>
        ) : filteredFaqs === null ? (
          <div
            className="skeleton-block skeleton-line"
            role="status"
            aria-label="Menyiapkan pertanyaan umum"
          />
        ) : filteredFaqs.length === 0 ? (
          <p className="commerce-muted">
            Tidak ada topik FAQ yang cocok dengan "{faqQuery}".
          </p>
        ) : (
          filteredFaqs.map((faq) => (
            <details key={faq.id} name="help-topics">
              <summary>{faq.question}</summary>
              <p>{faq.answer}</p>
            </details>
          ))
        )}
      </section>
    </div>
  );
}

function ProfileAvatar({ user }) {
  return (
    <span className="profile-avatar" aria-hidden="true">
      {user.avatar_id ? (
        <img
          src={"/cdn/img/u/" + encodeURIComponent(user.avatar_id) + ".webp"}
          alt=""
        />
      ) : (
        user.name.trim().slice(0, 1).toUpperCase()
      )}
    </span>
  );
}
function WhatsAppPanel() {
  const [profile, setProfile] = useState(null);
  const [waiting, setWaiting] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingPhone, setPendingPhone] = useState("");
  const [status, setStatus] = useState("");
  const [modalStatus, setModalStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api("/whatsapp").then(setProfile);
  useEffect(() => {
    load().catch((error) => setStatus(error.message));
  }, []);
  async function update(work, inModal = false) {
    setBusy(true);
    if (inModal) setModalStatus("");
    else setStatus("");
    try {
      await work();
    } catch (error) {
      if (inModal) setModalStatus(error.message);
      else setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }
  const closeModal = () => {
    setModalOpen(false);
    setWaiting(false);
    setModalStatus("");
    setPendingPhone("");
  };
  return (
    <section className="account-card account-form">
      <div className="commerce-heading">
        <div>
          <h2>WhatsApp</h2>
          <span
            className="commerce-badge"
            data-active={Boolean(profile?.phone)}
          >
            {profile?.phone ? "Terhubung" : "Belum terhubung"}
          </span>
        </div>
        {profile?.configured && (
          <button
            type="button"
            className={`button ${profile.phone ? "button-outline" : "button-primary"} button-sm`}
            disabled={busy}
            onClick={() => {
              setModalStatus("");
              setWaiting(false);
              setModalOpen(true);
            }}
          >
            {profile.phone ? "Ganti nomor" : "Tambah nomor WhatsApp"}
          </button>
        )}
      </div>
      {profile?.phone ? (
        <>
          <p>
            Nomor terverifikasi: <strong>+{profile.phone}</strong>
          </p>
          <label className="check-field">
            <input
              type="checkbox"
              checked={profile.updates}
              disabled={busy}
              onChange={(event) => {
                const updates = event.target.checked;
                update(async () => {
                  await api("/whatsapp/preferences", { updates });
                  await load();
                });
              }}
            />{" "}
            Kirim kabar pembayaran dan pengiriman lewat WhatsApp
          </label>
          <button
            type="button"
            className="text-action"
            disabled={busy}
            onClick={() =>
              update(async () => {
                await api("/whatsapp/preferences", {
                  updates: false,
                  remove: true,
                });
                setWaiting(false);
                await load();
                setStatus("Nomor WhatsApp dilepas.");
              })
            }
          >
            Lepas nomor
          </button>
        </>
      ) : (
        <p className="commerce-muted">
          Hubungkan nomor WhatsApp untuk menerima notifikasi pesanan, pembayaran, dan pemulihan akun.
        </p>
      )}
      {status && <p className="account-status" role="status">{status}</p>}

      {modalOpen && (
        <FormModal
          title={
            waiting
              ? "Masukkan Kode Verifikasi WhatsApp"
              : profile?.phone
                ? "Ganti Nomor WhatsApp"
                : "Tambah Nomor WhatsApp"
          }
          onClose={closeModal}
        >
          <form
            className="account-form"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = Object.fromEntries(new FormData(form));
              update(async () => {
                if (waiting) {
                  await api("/whatsapp/verify", { code: data.code });
                  await load();
                  closeModal();
                  setStatus("Nomor WhatsApp berhasil diverifikasi.");
                } else {
                  await api("/whatsapp/code", {
                    phone: data.phone,
                    password: data.password,
                  });
                  setPendingPhone(data.phone);
                  setWaiting(true);
                  setModalStatus("Kode 6 digit sudah dikirim ke WhatsApp Anda.");
                }
                form.reset();
              }, true);
            }}
          >
            {waiting ? (
              <>
                <p className="commerce-muted">
                  Masukkan kode 6 digit yang dikirim ke{" "}
                  <strong>{pendingPhone || "WhatsApp Anda"}</strong>.
                </p>
                {input("code", "Kode WhatsApp (6 digit)", "text", {
                  pattern: "[0-9]{6}",
                  inputMode: "numeric",
                  maxLength: 6,
                  placeholder: "123456",
                  autoComplete: "one-time-code",
                })}
              </>
            ) : (
              <>
                {input(
                  "phone",
                  profile?.phone ? "Nomor WhatsApp baru" : "Nomor WhatsApp",
                  "tel",
                  {
                    maxLength: 24,
                    placeholder: "081234567890",
                    autoComplete: "tel",
                  },
                )}
                {input("password", "Kata sandi saat ini", "password", {
                  minLength: 8,
                  maxLength: 128,
                  autoComplete: "current-password",
                })}
                <small className="commerce-muted">
                  Jika daftar menggunakan Google dan belum punya kata sandi, atur
                  terlebih dahulu melalui menu Lupa kata sandi.
                </small>
              </>
            )}
            {modalStatus && (
              <p className="account-status" role="status">
                {modalStatus}
              </p>
            )}
            <div className="commerce-actions">
              <button className="button button-primary" disabled={busy}>
                {busy
                  ? "Memproses..."
                  : waiting
                    ? "Verifikasi nomor"
                    : "Kirim kode WhatsApp"}
              </button>
              {waiting ? (
                <button
                  type="button"
                  className="button button-outline"
                  disabled={busy}
                  onClick={() => {
                    setWaiting(false);
                    setModalStatus("");
                  }}
                >
                  Ubah nomor
                </button>
              ) : (
                <button
                  type="button"
                  className="button button-outline"
                  disabled={busy}
                  onClick={closeModal}
                >
                  Batal
                </button>
              )}
            </div>
          </form>
        </FormModal>
      )}
      {!profile?.configured && profile && (
        <p className="commerce-muted">Layanan WhatsApp belum tersedia.</p>
      )}
    </section>
  );
}

let cachedSession = null;
let sessionFetched = false;
let sessionRequest = null;
function loadSession(force = false) {
  if (force) {
    sessionRequest = null;
    sessionFetched = false;
    window.__lsaBootSession = null;
  }
  if (!sessionRequest) {
    const boot = window.__lsaBootSession;
    window.__lsaBootSession = null;
    sessionRequest = (boot || api("/auth/session"))
      .then((data) => {
        cachedSession = data;
        sessionFetched = true;
        window.dispatchEvent(
          new CustomEvent("lapak-serba-ada-session", {
            detail: data?.user || null,
          }),
        );
        return data;
      })
      .catch((error) => {
        sessionRequest = null;
        throw error;
      });
  }
  return sessionRequest;
}

function sanitizeNext(raw) {
  if (
    typeof raw !== "string" ||
    !raw ||
    !raw.startsWith("/") ||
    /^\/[/\\]/.test(raw)
  )
    return "";
  try {
    const url = new URL(raw, location.origin);
    if (url.origin !== location.origin) return "";
    const collapsed = url.pathname.replace(/\/+/g, "/");
    if (
      /^\/users\/(login|register|recover|recover-wa)(\/|$)/.test(collapsed) ||
      /^\/api(\/|$)/.test(collapsed)
    )
      return "";
    return url.pathname + url.search + url.hash;
  } catch {
    return "";
  }
}

function StoreChatPanel({ user, chatSearch = "" }) {
  const [threads, setThreads] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [activeThread, setActiveThread] = useState(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef(null);

  const loadThreads = () =>
    api("/chat/threads").then(({ threads: list }) => setThreads(list || []));

  const loadMessages = (id) =>
    api(`/chat/threads/${id}/messages`).then(({ thread, messages: msgs }) => {
      setActiveThread(thread);
      setMessages(msgs || []);
      requestAnimationFrame(() => {
        if (listRef.current)
          listRef.current.scrollTop = listRef.current.scrollHeight;
      });
    });

  useEffect(() => {
    const params = new URLSearchParams(chatSearch || location.search);
    const storeName = params.get("store");
    const productId = Number(params.get("product") || 0) || undefined;
    (async () => {
      try {
        if (storeName) {
          const started = await api("/chat/start", { storeName, productId });
          setActiveId(started.id);
          await loadMessages(started.id);
        }
        await loadThreads();
      } catch (err) {
        setError(err.message);
      }
    })();
  }, [chatSearch]);

  useEffect(() => {
    if (!activeId) return;
    loadMessages(activeId).catch((err) => setError(err.message));
    const timer = setInterval(() => {
      loadMessages(activeId).catch(() => {});
      loadThreads().catch(() => {});
    }, 6000);
    return () => clearInterval(timer);
  }, [activeId]);

  async function sendMessage(event) {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || !activeId || busy) return;
    setBusy(true);
    setError("");
    try {
      const { message: created } = await api(
        `/chat/threads/${activeId}/messages`,
        { body: text },
      );
      setDraft("");
      if (created) {
        setMessages((prev) =>
          prev.some((m) => m.id === created.id) ? prev : [...prev, created],
        );
        requestAnimationFrame(() => {
          if (listRef.current)
            listRef.current.scrollTop = listRef.current.scrollHeight;
        });
      }
      await Promise.all([loadMessages(activeId), loadThreads()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="account-card store-chat-shell">
      <div className="store-chat-sidebar">
        <h3>Percakapan</h3>
        {!threads.length && (
          <p className="commerce-muted" style={{ fontSize: 13 }}>
            Belum ada chat. Klik "Chat penjual" di halaman produk atau toko.
          </p>
        )}
        <ul className="store-chat-thread-list">
          {threads.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                className={`store-chat-thread-btn${activeId === t.id ? " is-active" : ""}`}
                onClick={() => setActiveId(t.id)}
              >
                <div className="store-chat-thread-head">
                  <strong>{t.counterpart_name}</strong>
                  {t.unread_count > 0 && (
                    <span className="commerce-badge" data-active="true">
                      {t.unread_count}
                    </span>
                  )}
                </div>
                <small className="commerce-muted">
                  {t.last_message || t.product_name || "Mulai percakapan"}
                </small>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="store-chat-main">
        {!activeThread ? (
          <div className="store-chat-empty">
            <p className="commerce-muted">
              Pilih percakapan di sebelah kiri untuk mulai berkirim pesan.
            </p>
          </div>
        ) : (
          <>
            <header className="store-chat-head">
              <div>
                <strong>{activeThread.counterpart_name}</strong>
                {activeThread.product_name && (
                  <small className="commerce-muted">
                    Produk: {activeThread.product_name}
                  </small>
                )}
              </div>
              {!activeThread.is_seller && (
                <a
                  className="text-action"
                  href={`/store/${encodeURIComponent(activeThread.store_name)}`}
                >
                  Lihat toko
                </a>
              )}
            </header>
            <div className="store-chat-messages" ref={listRef}>
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`store-chat-bubble${m.sender === user.id ? " is-mine" : ""}`}
                >
                  <p>{m.body}</p>
                  <small>
                    {new Date(m.created_at).toLocaleTimeString("id-ID", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </small>
                </div>
              ))}
              {!messages.length && (
                <p className="commerce-muted" style={{ textAlign: "center" }}>
                  Belum ada pesan. Sapa penjual untuk menanyakan stok atau produk.
                </p>
              )}
            </div>
            <form className="store-chat-composer" onSubmit={sendMessage}>
              <input
                type="text"
                maxLength={800}
                placeholder="Tulis pesan..."
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <button
                className="button button-primary"
                disabled={busy || !draft.trim()}
              >
                Kirim
              </button>
            </form>
          </>
        )}
        {error && (
          <p className="field-warning" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

const knownPaymentLogos = new Set([
  "wallet",
  "gopay",
  "other_qris",
  "shopeepay",
  "bca_va",
  "bni_va",
  "bri_va",
  "echannel",
  "permata_va",
  "cimb_va",
  "credit_card",
  "indomaret",
  "alfamart",
]);

function PaymentLogo({ id }) {
  if (knownPaymentLogos.has(id)) {
    return (
      <span className="payment-logo-badge" aria-hidden="true">
        <img
          className="payment-logo-img"
          src={`/payments/${id}.svg?v=20261214`}
          alt=""
          width="62"
          height="30"
          loading="lazy"
          decoding="async"
        />
      </span>
    );
  }
  return (
    <span className="payment-logo-badge" aria-hidden="true">
      PAY
    </span>
  );
}

function notifMeta(notice) {
  const key = String(notice?.event_key || "").toLowerCase();
  const msg = String(notice?.message || "").toLowerCase();
  if (key.startsWith("ppob:") || msg.includes("pulsa") || msg.includes("pln") || msg.includes("transaksi digital")) {
    return { title: "Transaksi Digital", kind: "ppob" };
  }
  if (key.startsWith("payment") || key.startsWith("refund") || msg.includes("pembayaran") || msg.includes("wallet") || msg.includes("saldo")) {
    return { title: "Pembayaran & Saldo", kind: "payment" };
  }
  if (key.startsWith("shipment") || key.startsWith("awb") || key.startsWith("delivered") || msg.includes("resi") || msg.includes("paket") || msg.includes("dikirim")) {
    return { title: "Pengiriman Paket", kind: "shipping" };
  }
  if (key.startsWith("order") || msg.includes("pesanan")) {
    return { title: "Pesanan", kind: "order" };
  }
  if (key.startsWith("store") || msg.includes("toko")) {
    return { title: "Status Toko", kind: "store" };
  }
  if (key.startsWith("chat") || key.startsWith("support") || msg.includes("pesan") || msg.includes("chat")) {
    return { title: "Pesan Baru", kind: "chat" };
  }
  return { title: "Pemberitahuan", kind: "bell" };
}

function NotifIcon({ kind }) {
  if (kind === "ppob") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>
    );
  }
  if (kind === "payment") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <line x1="2" y1="10" x2="22" y2="10" />
      </svg>
    );
  }
  if (kind === "shipping") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="1" y="3" width="15" height="13" rx="1" />
        <polygon points="16 8 20 8 23 11 23 16 16 16 16 8" />
        <circle cx="5.5" cy="18.5" r="2.5" />
        <circle cx="18.5" cy="18.5" r="2.5" />
      </svg>
    );
  }
  if (kind === "order") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
        <line x1="3" y1="6" x2="21" y2="6" />
        <path d="M16 10a4 4 0 0 1-8 0" />
      </svg>
    );
  }
  if (kind === "store") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 9l2-5h14l2 5" />
        <path d="M4 9v11h16V9" />
        <path d="M9 20v-6h6v6" />
      </svg>
    );
  }
  if (kind === "chat") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

function notifTimeBucket(iso) {
  if (!iso) return "earlier";
  const d = new Date(iso);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86400000;
  const t = d.getTime();
  if (t >= startToday) return "today";
  if (t >= startYesterday) return "yesterday";
  return "earlier";
}

function notifRelativeTime(iso) {
  if (!iso) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return "Baru saja";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m lalu`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}j lalu`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}h lalu`;
  return new Date(iso).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

function ReviewModal({ order, item, user, onClose, onSubmitted }) {
  const [score, setScore] = useState(0);
  const [hoverScore, setHoverScore] = useState(0);
  const [message, setMessage] = useState("");
  const [photoIds, setPhotoIds] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function uploadPhotos(event) {
    const picked = Array.from(event.target.files || []).slice(
      0,
      4 - photoIds.length,
    );
    event.target.value = "";
    if (!picked.length) return;
    setUploading(true);
    setError("");
    try {
      const added = [];
      for (const file of picked) {
        if (file.size > 8 * 1024 * 1024)
          throw new Error("Ukuran maksimal foto 8 MB.");
        const res = await fetch(
          `/api/checkout/orders/${order.id}/review-photo?productId=${item.id}`,
          {
            method: "PUT",
            headers: { "Content-Type": file.type },
            body: file,
            signal: AbortSignal.timeout(15000),
          },
        );
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.id)
          throw new Error(body.error || "Foto gagal diunggah.");
        added.push(body.id);
      }
      setPhotoIds((prev) => [...prev, ...added]);
    } catch (err) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  }

  async function removePhoto(pid) {
    setPhotoIds((prev) => prev.filter((id) => id !== pid));
    api(`/checkout/orders/${order.id}/review-photo/${pid}`, {
      method: "DELETE",
    }).catch(() => {});
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!score) {
      setError("Pilih rating bintang terlebih dahulu.");
      return;
    }
    if (message.trim().length < 3) {
      setError("Tulis ulasan minimal 3 karakter.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await api(`/checkout/orders/${order.id}/reviews`, {
        productId: item.id,
        score,
        message: message.trim(),
      });
      await onSubmitted();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  const activeStars = hoverScore || score;

  return (
    <div
      className="address-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="address-modal-dialog review-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-modal-title"
      >
        <div className="address-modal-head">
          <div className="review-modal-user">
            <ProfileAvatar user={user} />
            <div>
              <strong id="review-modal-title">{user.name}</strong>
              <small className="commerce-muted">Memposting untuk Publik</small>
            </div>
          </div>
          <button
            type="button"
            className="text-action"
            onClick={onClose}
            disabled={submitting}
          >
            Tutup
          </button>
        </div>
        <div className="review-modal-product">
          <img
            src={`/cdn/img/p/${item.id}-160.webp`}
            alt=""
            width="44"
            height="44"
          />
          <div>
            <strong>{item.name}</strong>
            {item.variant && (
              <small className="commerce-muted">{item.variant}</small>
            )}
          </div>
        </div>
        <form className="account-form" onSubmit={handleSubmit}>
          <div
            className="review-star-picker"
            role="radiogroup"
            aria-label="Pilih rating bintang"
            onMouseLeave={() => setHoverScore(0)}
          >
            {[1, 2, 3, 4, 5].map((value) => (
              <button
                key={value}
                type="button"
                className={`review-star-btn${value <= activeStars ? " is-active" : ""}`}
                role="radio"
                aria-checked={score === value}
                aria-label={`${value} bintang`}
                onMouseEnter={() => setHoverScore(value)}
                onClick={() => setScore(value)}
              >
                ★
              </button>
            ))}
          </div>
          <label className="review-textarea-label">
            <strong>Coba jelaskan pengalaman Anda</strong>
            <textarea
              rows="4"
              minLength={3}
              maxLength={600}
              required
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Bagikan pengalaman Anda tentang kualitas produk ini..."
            />
          </label>
          <div className="review-photo-upload-area">
            <label
              className="review-add-photo-btn"
              aria-disabled={uploading || submitting || photoIds.length >= 4}
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
                <circle cx="12" cy="13" r="3" />
              </svg>
              <span>
                {uploading
                  ? "Mengunggah foto..."
                  : `Tambahkan foto${photoIds.length ? ` (${photoIds.length}/4)` : ""}`}
              </span>
              <input
                className="sr-only"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                disabled={uploading || submitting || photoIds.length >= 4}
                onChange={uploadPhotos}
              />
            </label>
            {photoIds.length > 0 && (
              <div className="complaint-photo-grid">
                {photoIds.map((pid) => (
                  <div key={pid} className="complaint-photo-item">
                    <img
                      src={`/cdn/img/r/${pid}.webp`}
                      alt="Foto ulasan"
                      width="64"
                      height="64"
                    />
                    <button
                      type="button"
                      aria-label="Hapus foto"
                      onClick={() => removePhoto(pid)}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          {error && (
            <p className="field-warning" role="alert">
              {error}
            </p>
          )}
          <div className="commerce-actions">
            <button
              className="button button-primary"
              disabled={submitting || uploading}
            >
              {submitting ? "Mengirim..." : "Kirim ulasan"}
            </button>
            <button
              type="button"
              className="button button-outline"
              disabled={submitting}
              onClick={onClose}
            >
              Batal
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function TwoFactorPanel({ user, onUpdateTotp }) {
  const [setup, setSetup] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function startSetup() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await api("/auth/2fa/setup", {});
      setSetup(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function enable2fa(event) {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get("code");
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api("/auth/2fa/enable", { code });
      setSetup(null);
      onUpdateTotp(true);
      setMessage("Verifikasi 2 langkah (Authenticator App) aktif.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function disable2fa(event) {
    event.preventDefault();
    const { currentPassword, code } = Object.fromEntries(
      new FormData(event.currentTarget),
    );
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api("/auth/2fa/disable", { currentPassword, code });
      onUpdateTotp(false);
      setMessage("Verifikasi 2 langkah dinonaktifkan.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="account-form">
      <hr className="security-divider" />
      <div className="address-card-head">
        <div>
          <h4>Verifikasi 2 langkah (Authenticator App)</h4>
          <small className="commerce-muted">
            Lindungi login, perubahan kata sandi, dan penarikan saldo dengan Google Authenticator / Authy.
          </small>
        </div>
        <span
          className="commerce-badge"
          data-active={Boolean(user.totp_enabled)}
        >
          {user.totp_enabled ? "Aktif" : "Belum aktif"}
        </span>
      </div>
      {!user.totp_enabled && !setup && (
        <div>
          <button
            type="button"
            className="button button-outline"
            disabled={busy}
            onClick={startSetup}
          >
            Aktifkan Authenticator App
          </button>
        </div>
      )}
      {!user.totp_enabled && setup && (
        <form className="totp-setup-card" onSubmit={enable2fa}>
          <div className="totp-qr-wrap">
            <img
              src={setup.qrDataUrl}
              alt="QR Code Authenticator App"
              width="180"
              height="180"
            />
            <div className="account-form">
              <strong>1. Pindai QR Code di HP</strong>
              <small className="commerce-muted">
                Buka Google Authenticator, Microsoft Authenticator, atau Authy lalu pindai QR di samping. Atau masukkan kunci manual:
              </small>
              <code className="totp-secret-code">{setup.secret}</code>
            </div>
          </div>
          <label>
            <strong>2. Masukkan kode 6 digit dari aplikasi</strong>
            <OtpInput name="code" length={6} />
          </label>
          <div className="commerce-actions">
            <button className="button button-primary" disabled={busy}>
              Konfirmasi &amp; Aktifkan
            </button>
            <button
              type="button"
              className="button button-outline"
              disabled={busy}
              onClick={() => setSetup(null)}
            >
              Batal
            </button>
          </div>
        </form>
      )}
      {user.totp_enabled && (
        <details>
          <summary className="text-action">Nonaktifkan Authenticator App</summary>
          <form className="account-form" onSubmit={disable2fa}>
            <PasswordField
              name="currentPassword"
              label="Kata sandi saat ini"
              autoComplete="current-password"
              helper=""
            />
            <label>
              Kode 6 digit Authenticator App
              <input
                name="code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                placeholder="000000"
              />
            </label>
            <button className="button button-outline" disabled={busy}>
              Nonaktifkan 2FA
            </button>
          </form>
        </details>
      )}
      {message && (
        <p className="field-ok" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="field-warning" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function Account({ mode, nextPath = "", editorId, storeTab, chatSearch = "" }) {
  const [session, setSession] = useState(cachedSession);
  const [sessionReady, setSessionReady] = useState(sessionFetched);
  const [sessionError, setSessionError] = useState(false);
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const [token, setToken] = useState("");
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(null);
  const [login2fa, setLogin2fa] = useState(null);
  const [authDraft, setAuthDraft] = useState({});
  const [resendWait, setResendWait] = useState(0);
  const [loginWait, setLoginWait] = useState(0);
  const [avatarPreview, setAvatarPreview] = useState("");
  const [photoName, setPhotoName] = useState("");
  const [status, setStatus] = useState("");
  const keepStatusRef = useRef(false);
  useEffect(() => {
    if (resendWait <= 0) return;
    const t = setTimeout(() => setResendWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [resendWait]);
  useEffect(() => {
    if (loginWait <= 0) return;
    const t = setTimeout(() => setLoginWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [loginWait]);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const authError = params.get("auth_error");
    const google2fa = params.get("google_2fa");
    const googleEmail = params.get("email") || "";
    if (!authError && !google2fa) return;
    const errorMessages = {
      google_cancelled: "Login dengan Google dibatalkan.",
      google_state: "Sesi login Google kedaluwarsa. Silakan coba lagi.",
      google_unverified: "Email Google kamu belum terverifikasi.",
      google_conflict: "Akun email ini sudah terhubung dengan akun Google lain.",
      google_unconfigured: "Login Google belum dikonfigurasi pada server.",
      google_failed: "Gagal masuk dengan Google. Silakan coba lagi.",
    };
    if (authError) {
      keepStatusRef.current = true;
      setStatus(errorMessages[authError] || errorMessages.google_failed);
      params.delete("auth_error");
    }
    if (google2fa) {
      setLogin2fa({ challengeToken: google2fa, email: googleEmail });
      params.delete("google_2fa");
      params.delete("email");
    }
    const cleanUrl =
      location.pathname + (params.toString() ? "?" + params.toString() : "");
    history.replaceState(null, "", cleanUrl);
  }, [mode]);
  const [busy, setBusy] = useState(false);
  const [store, setStore] = useState(null);
  const [storeLoaded, setStoreLoaded] = useState(false);
  const [requests, setRequests] = useState([]);
  const [requestsLoaded, setRequestsLoaded] = useState(false);
  const [orders, setOrders] = useState([]);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [orderFilter, setOrderFilter] = useState("all");
  const [orderQuery, setOrderQuery] = useState("");
  const [sales, setSales] = useState([]);
  const [salesLoaded, setSalesLoaded] = useState(false);
  const [refunds, setRefunds] = useState([]);
  const [refundsLoaded, setRefundsLoaded] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [notificationsLoaded, setNotificationsLoaded] = useState(false);
  const [notifTab, setNotifTab] = useState("all");
  const [addresses, setAddresses] = useState(null);
  const [editing, setEditing] = useState(null);
  const [reviewTarget, setReviewTarget] = useState(null);
  const [rejectStoreTarget, setRejectStoreTarget] = useState(null);
  const [sellerModal, setSellerModal] = useState(null);
  const [storeApplyOpen, setStoreApplyOpen] = useState(false);
  const [storePhotoPreview, setStorePhotoPreview] = useState("");
  const [storePhotoName, setStorePhotoName] = useState("");
  useEffect(() => {
    if (sessionReady && session) return;
    let active = true;
    setSessionError(false);
    loadSession(sessionAttempt > 0)
      .then((data) => {
        if (!active) return;
        setSession(data);
        setSessionReady(true);
        setSessionError(false);
      })
      .catch(() => {
        if (!active) return;
        setStatus("Layanan akun belum bisa dimuat.");
        setSessionError(true);
        setSessionReady(true);
      });
    return () => {
      active = false;
    };
  }, [sessionReady, sessionAttempt]);
  useEffect(() => {
    const onUnauthorized = () => {
      sessionRequest = null;
      cachedSession = cachedSession ? { ...cachedSession, user: null } : null;
      keepStatusRef.current = true;
      setStatus("Sesi kamu telah berakhir. Masuk kembali untuk melanjutkan.");
      setSession((current) => (current ? { ...current, user: null } : null));
      window.dispatchEvent(
        new CustomEvent("lapak-serba-ada-session", { detail: null }),
      );
    };
    window.addEventListener("lapak-serba-ada-unauthorized", onUnauthorized);
    return () =>
      window.removeEventListener(
        "lapak-serba-ada-unauthorized",
        onUnauthorized,
      );
  }, []);
  function updateSession(nextSession) {
    cachedSession = nextSession;
    sessionFetched = true;
    setSessionError(false);
    setSession(nextSession);
  }
  const user = session?.user;
  useEffect(() => {
    setStore(null);
    setStoreLoaded(false);
    setRequests([]);
    setRequestsLoaded(false);
    setOrders([]);
    setOrdersLoaded(false);
    setSales([]);
    setSalesLoaded(false);
    setRefunds([]);
    setRefundsLoaded(false);
    setNotifications([]);
    setNotificationsLoaded(false);
    setAddresses(null);
    setEditing(null);
  }, [user?.id]);
  const safeNext = sanitizeNext(nextPath);
  useEffect(() => {
    if (user && safeNext) navigate(safeNext, { replace: true });
  }, [user, safeNext]);
  useEffect(() => {
    if (keepStatusRef.current) keepStatusRef.current = false;
    else setStatus("");
    setPending(null);
    setToken("");
    setRetry((value) => value + 1);
  }, [mode]);
  const addressMode = mode === "alamat";
  const loadAddresses = () =>
    api("/checkout/options")
      .then((data) => setAddresses(data.addresses))
      .catch((error) => {
        setAddresses([]);
        throw error;
      });
  useEffect(() => {
    if (user && addressMode)
      loadAddresses().catch((error) => setStatus(error.message));
  }, [user, addressMode]);
  const waReset = mode === "pulihkan-wa";
  const next = safeNext ? "?next=" + encodeURIComponent(safeNext) : "";
  const signInHash = "/users/login" + next;
  const action =
    mode === "daftar"
      ? "register"
      : mode === "pulihkan" || waReset
        ? "reset"
        : "login";
  const ready = waReset
    ? Boolean(session?.siteKey && session.whatsappReady)
    : action === "login"
      ? Boolean(session?.siteKey)
      : session?.registrationReady;

  function loadStores() {
    return Promise.all([
      api("/store").then(setStore),
      user?.role === "admin"
        ? api("/admin/stores").then((data) => {
            setRequests(data.stores);
            setRequestsLoaded(true);
          })
        : Promise.resolve().then(() => setRequestsLoaded(true)),
    ]).finally(() => setStoreLoaded(true));
  }
  useEffect(() => {
    if (user && ["toko", "admin"].includes(mode))
      loadStores().catch((error) => setStatus(error.message));
  }, [user, mode, storeTab]);
  useEffect(() => {
    if (user && mode === "pesanan")
      loadOrders().catch((error) => setStatus(error.message));
  }, [user, mode]);
  useEffect(() => {
    if (!user || mode !== "pesanan") return;
    const timer = setInterval(() => loadOrders().catch(() => {}), 20000);
    return () => clearInterval(timer);
  }, [user, mode]);
  const loadOrders = () =>
    api("/checkout/orders")
      .then((data) => {
        setOrders(data.orders);
        setOrdersLoaded(true);
      })
      .catch((error) => {
        setOrdersLoaded(true);
        throw error;
      });
  const loadRefunds = () =>
    api("/checkout/refunds")
      .then((data) => {
        setRefunds(data.refunds);
        setRefundsLoaded(true);
      })
      .catch((error) => {
        setRefundsLoaded(true);
        throw error;
      });
  useEffect(() => {
    if (user?.role === "admin" && mode === "admin")
      loadRefunds().catch((error) => setStatus(error.message));
  }, [user, mode]);
  const loadNotifications = () =>
    api("/notifications")
      .then((data) => {
        setNotifications(data.notifications);
        setNotificationsLoaded(true);
      })
      .catch((error) => {
        setNotificationsLoaded(true);
        throw error;
      });
  useEffect(() => {
    if (user && mode === "notifikasi")
      loadNotifications().catch((error) => setStatus(error.message));
  }, [user, mode]);
  const approved = store?.store?.status === "approved";
  const loadSales = () =>
    api("/checkout/seller-orders")
      .then((data) => {
        setSales(data.orders);
        setSalesLoaded(true);
      })
      .catch((error) => {
        setSalesLoaded(true);
        throw error;
      });
  useEffect(() => {
    if (
      (approved && mode === "toko") ||
      (user?.role === "admin" && mode === "admin")
    )
      loadSales().catch((error) => setStatus(error.message));
  }, [approved, user?.role, mode]);
  const sectionMode = [
    "profil",
    "alamat",
    "pesanan",
    "chat",
    "notifikasi",
    "toko",
    "toko-editor",
    "wallet",
    "affiliate",
    "admin",
  ].includes(mode);
  useEffect(() => {
    if (!sessionReady || user || !sectionMode) return;
    navigate(
      "/users/login?next=" +
        encodeURIComponent(location.pathname + location.search),
      { replace: true },
    );
  }, [sessionReady, user, sectionMode]);

  async function run(work) {
    setBusy(true);
    setStatus("");
    try {
      await work();
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }
  function submit(work) {
    return (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget));
      run(() => work(data, event.currentTarget));
    };
  }

  return (
    <>
      <p className="account-status" role="status">
        {status}
      </p>
      {!sessionReady || (sectionMode && !user && !sessionError) ? (
        <div className="account-card account-loading-card" aria-busy="true">
          <span className="sr-only" role="status">
            Akun sedang disiapkan
          </span>
          <span
            className="skeleton-block skeleton-line short"
            aria-hidden="true"
          ></span>
          <span
            className="skeleton-block skeleton-line wide"
            aria-hidden="true"
          ></span>
          <span
            className="skeleton-block skeleton-line medium"
            aria-hidden="true"
          ></span>
          <span
            className="skeleton-block skeleton-button"
            aria-hidden="true"
          ></span>
        </div>
      ) : sessionError && !session ? (
        <div className="account-card account-form">
          <p>Layanan akun belum bisa dimuat. Periksa koneksi lalu coba lagi.</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              setSessionReady(false);
              setSessionAttempt((value) => value + 1);
            }}
          >
            Coba lagi
          </button>
        </div>
      ) : !user && mode === "bantuan" ? (
        <div className="account-form">
          <SupportPanel isGuest />
        </div>
      ) : !user ? (
        <div className="account-card auth-card">
          <div className="auth-tabs" role="navigation" aria-label="Pilih masuk atau daftar">
            <a
              className="auth-tab"
              href={signInHash}
              aria-current={action === "login" ? "page" : undefined}
            >
              Masuk
            </a>
            <a
              className="auth-tab"
              href={"/users/register" + next}
              aria-current={action === "register" ? "page" : undefined}
            >
              Daftar
            </a>
          </div>
          <form
            className="account-form"
            onSubmit={submit(async (data) => {
              if (login2fa) {
                const verified = await api("/auth/login-2fa", {
                  challengeToken: login2fa.challengeToken,
                  code: data.code,
                });
                setLogin2fa(null);
                updateSession({ ...session, user: verified.user });
                window.dispatchEvent(
                  new CustomEvent("lapak-serba-ada-session", {
                    detail: verified.user,
                  }),
                );
                if (!safeNext) navigate("/users", { replace: true });
                return;
              }
              if (pending) {
                if (waReset) {
                  await api("/whatsapp/reset", { ...data, phone: pending });
                  keepStatusRef.current = true;
                  setPending(null);
                  setStatus("Kata sandi diperbarui. Kamu bisa masuk sekarang.");
                  navigate(signInHash, { replace: true });
                  return;
                }
                const verified = await api("/auth/verify", {
                  ...data,
                  purpose: action,
                  email: pending,
                });
                if (verified.user) {
                  setPending(null);
                  setAuthDraft({});
                  updateSession({ ...session, user: verified.user });
                  window.dispatchEvent(
                    new CustomEvent("lapak-serba-ada-session", {
                      detail: verified.user,
                    }),
                  );
                  if (!safeNext) navigate("/users", { replace: true });
                  return;
                }
                keepStatusRef.current = true;
                setPending(null);
                setStatus("Verifikasi berhasil. Kamu bisa masuk sekarang.");
                navigate(signInHash, { replace: true });
                return;
              }
              try {
                const result = await api(
                  waReset
                    ? "/whatsapp/reset-code"
                    : action === "login"
                      ? "/auth/login"
                      : "/auth/code",
                  { ...data, token, purpose: action },
                );
                if (result.requires2fa) {
                  setLogin2fa({
                    challengeToken: result.challengeToken,
                    email: data.email,
                  });
                } else if (result.user) {
                  updateSession({ ...session, user: result.user });
                  window.dispatchEvent(
                    new CustomEvent("lapak-serba-ada-session", {
                      detail: result.user,
                    }),
                  );
                  if (!safeNext) navigate("/users", { replace: true });
                } else {
                  setAuthDraft(data);
                  setResendWait(60);
                  setPending(waReset ? data.phone : data.email);
                }
              } catch (error) {
                if (
                  action === "register" &&
                  error?.status === 409 &&
                  /email sudah terdaftar/i.test(error.message)
                ) {
                  setAuthDraft({ email: data.email });
                  keepStatusRef.current = true;
                  setPending(null);
                  setStatus(
                    "Email sudah terdaftar. Silakan masuk dengan kata sandimu.",
                  );
                  navigate(signInHash, { replace: true });
                  return;
                }
                if (action === "login") {
                  const waitMatch = /Tunggu (\d+) detik/i.exec(
                    String(error?.message || ""),
                  );
                  if (waitMatch) setLoginWait(Math.min(10, Number(waitMatch[1])));
                }
                throw error;
              } finally {
                setToken("");
                setRetry((value) => value + 1);
              }
            })}
          >
            <h1 className="auth-heading">
              {login2fa
                ? "Verifikasi 2 Langkah"
                : pending
                  ? "Verifikasi OTP"
                  : action === "register"
                    ? "Daftar akun baru"
                    : action === "reset"
                      ? "Pulihkan akun"
                      : "Masuk ke Lapak Serba Ada"}
            </h1>
            {login2fa && (
              <div className="auth-otp-panel">
                <p className="otp-subtitle">
                  Masukkan kode 6 digit dari aplikasi Authenticator untuk masuk ke{" "}
                  <strong>{login2fa.email}</strong>.
                </p>
                <OtpInput name="code" length={6} />
                <div className="otp-actions-stack">
                  <button
                    className="button button-primary otp-btn-pill"
                    disabled={busy}
                  >
                    Verifikasi &amp; Masuk
                  </button>
                  <button
                    type="button"
                    className="button button-outline otp-btn-pill"
                    disabled={busy}
                    onClick={() => setLogin2fa(null)}
                  >
                    Batal
                  </button>
                </div>
              </div>
            )}
            {!pending && !login2fa && (
              <>
                {action === "register" && (
                  <>
                    {input("name", "Nama lengkap", "text", {
                      maxLength: 80,
                      defaultValue: authDraft.name || "",
                      autoComplete: "name",
                    })}
                    <UsernameField defaultValue={authDraft.username || ""} />
                  </>
                )}
                {waReset
                  ? input("phone", "Nomor WhatsApp terverifikasi", "tel", {
                      key: "auth-phone",
                      defaultValue: authDraft.phone || "",
                      placeholder: "Contoh: 081234567890",
                      autoComplete: "tel",
                      maxLength: 24,
                    })
                  : input("email", "Email", "email", {
                      key: "auth-email",
                      defaultValue: authDraft.email || "",
                      placeholder: "nama@email.com",
                      autoComplete: "email",
                    })}
                {action !== "reset" && (
                  <PasswordField
                    name="password"
                    label="Kata sandi"
                    autoComplete={
                      action === "login" ? "current-password" : "new-password"
                    }
                    validateLive={action === "register"}
                    helper={
                      action === "register"
                        ? "Minimal 8 karakter, huruf kecil, huruf besar, dan simbol."
                        : ""
                    }
                  />
                )}
                <Challenge
                  siteKey={session?.siteKey}
                  action={action}
                  setToken={setToken}
                  retry={retry}
                  onRetry={() => setRetry((v) => v + 1)}
                />
              </>
            )}
            {pending && (
              <div className="auth-otp-panel">
                <p className="otp-subtitle">
                  Masukkan kode OTP 6 digit yang dikirim ke{" "}
                  <strong>{pending}</strong> untuk menyelesaikan verifikasi.
                </p>
                <OtpInput name="code" length={6} />
                {action === "reset" && (
                  <PasswordField
                    name="password"
                    label="Kata sandi baru"
                    autoComplete="new-password"
                    validateLive
                  />
                )}
                <div className="otp-meta-row">
                  <span className="otp-timer">
                    {resendWait > 0 ? (
                      <>
                        Sisa waktu:{" "}
                        <strong>
                          00:{String(resendWait).padStart(2, "0")}s
                        </strong>
                      </>
                    ) : (
                      "Kode dapat diminta ulang"
                    )}
                  </span>
                  <span className="otp-resend-wrap">
                    Belum terima kode?{" "}
                    <button
                      className="text-action otp-resend-link"
                      type="button"
                      disabled={busy || resendWait > 0}
                      onClick={() => {
                        if (waReset) {
                          setPending(null);
                          return;
                        }
                        run(async () => {
                          await api("/auth/resend", {
                            email: pending,
                            purpose: action,
                          });
                          setResendWait(60);
                          setStatus("Kode OTP baru telah dikirim ke " + pending + ".");
                        });
                      }}
                    >
                      Kirim ulang
                    </button>
                  </span>
                </div>
                <div className="otp-actions-stack">
                  <button
                    className="button button-primary otp-btn-pill"
                    disabled={busy}
                  >
                    Verifikasi
                  </button>
                  <button
                    type="button"
                    className="button button-outline otp-btn-pill"
                    disabled={busy}
                    onClick={() => setPending(null)}
                  >
                    Batal
                  </button>
                </div>
                <small className="commerce-muted otp-footer-note">
                  Tidak menerima email? Cek folder spam, atau{" "}
                  <a href={signInHash}>Masuk</a> jika sudah terdaftar.
                </small>
              </div>
            )}
            {!pending && !login2fa && session && !ready && (
              <p>Layanan akun belum aktif.</p>
            )}
            {!pending && !login2fa && (
              <button
                className="button button-primary"
                disabled={busy || !ready || !token || (action === "login" && loginWait > 0)}
              >
                {action === "login"
                  ? loginWait > 0
                    ? `Tunggu ${loginWait} detik...`
                    : "Masuk"
                  : "Kirim kode"}
              </button>
            )}
            {!pending && !login2fa && (action === "login" || action === "register") && (
              <>
                <div className="auth-divider" aria-hidden="true">
                  <span>atau</span>
                </div>
                <a
                  className="button google-auth-btn"
                  href={
                    "/api/auth/google" +
                    (safeNext ? "?next=" + encodeURIComponent(safeNext) : "")
                  }
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    aria-hidden="true"
                  >
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                    />
                  </svg>
                  <span>
                    {action === "register"
                      ? "Daftar dengan Google"
                      : "Masuk dengan Google"}
                  </span>
                </a>
              </>
            )}
            {action === "login" && (
              <a className="text-action" href={"/users/recover" + next}>
                Lupa kata sandi
              </a>
            )}
            {action === "reset" && session?.whatsappReady && !pending && (
              <a
                className="text-action"
                href={(waReset ? "/users/recover" : "/users/recover-wa") + next}
              >
                {waReset ? "Pulihkan lewat email" : "Pulihkan lewat WhatsApp"}
              </a>
            )}
          </form>
        </div>
      ) : (
        <div
          className={`account-layout${sectionMode || mode === "bantuan" ? " is-subpage" : ""}${mode === "chat" || mode === "bantuan" ? " is-standalone-chat" : ""}`}
        >
          {mode !== "chat" && mode !== "bantuan" && (
          <aside className="account-sidebar" aria-label="Navigasi akun">
            <div className="account-card profile-header">
              <ProfileAvatar user={user} />
              <div>
                <h2>{user.name}</h2>
                <p className="profile-username">@{user.username}</p>
                <p>{user.email}</p>
                <small>
                  {
                    {
                      admin: "Administrator",
                      seller: "Penjual",
                      customer: "Pembeli",
                    }[user.role]
                  }
                </small>
              </div>
              <button
                className="button button-outline"
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api("/auth/logout", {});
                    updateSession({ ...session, user: null });
                    setStore(null);
                    setRequests([]);
                    setPending(null);
                    window.dispatchEvent(
                      new CustomEvent("lapak-serba-ada-session", {
                        detail: null,
                      }),
                    );
                    navigate("/users", { replace: true });
                  })
                }
              >
                Keluar
              </button>
            </div>
            <nav className="account-menu profile-menu" aria-label="Menu akun">
              <strong className="account-menu-heading">Akun Saya</strong>
              {[
                ["profil", "profile", "Edit profil", "person"],
                ["alamat", "addresses", "Alamat", "house"],
                ["pesanan", "orders", "Pesanan saya", "journal"],
                ["notifikasi", "notifications", "Notifikasi", "bell"],
                ["wallet", "wallet", "Wallet", "wallet"],
              ].map(([route, slug, label, icon]) => (
                <a
                  key={route}
                  href={"/users/" + slug}
                  aria-current={mode === route ? "page" : undefined}
                >
                  <span className={`icon icon-${icon}`} aria-hidden="true" />
                  {label}
                </a>
              ))}
              <strong className="account-menu-heading">Lainnya</strong>
              {[
                ["toko", "store", "Toko saya", "shop"],
                ["affiliate", "affiliate", "Affiliate", "share"],
                ...(user.role === "admin"
                  ? [["admin", "admin", "Panel admin", "grid"]]
                  : []),
              ].map(([route, slug, label, icon]) => (
                <a
                  key={route}
                  href={"/users/" + slug}
                  aria-current={mode === route ? "page" : undefined}
                >
                  <span className={`icon icon-${icon}`} aria-hidden="true" />
                  {label}
                </a>
              ))}
              <a href="/wishlist">
                <span className="icon icon-heart" aria-hidden="true" />
                Wishlist
              </a>
              <a href="/cart">
                <span className="icon icon-cart" aria-hidden="true" />
                Keranjang saya
              </a>
            </nav>
          </aside>
          )}
          <div className="account-content">
            {!sectionMode && mode !== "bantuan" && (
              <section className="account-card account-welcome">
                <h2>Halo, {user.name}</h2>
                <p>
                  Kelola pesanan, saldo Wallet, alamat, dan pengaturan akunmu di
                  satu tempat.
                </p>
                <div className="account-hub-grid">
                  <a className="account-hub-tile" href="/users/orders">
                    <strong>Pesanan saya</strong>
                    <small>Pantau pengiriman &amp; konfirmasi terima</small>
                  </a>
                  <a className="account-hub-tile" href="/users/wallet">
                    <strong>Wallet</strong>
                    <small>Saldo, isi saldo, &amp; penarikan</small>
                  </a>
                  <a className="account-hub-tile" href="/users/addresses">
                    <strong>Alamat pengiriman</strong>
                    <small>Atur alamat utama &amp; tujuan kirim</small>
                  </a>
                  <a className="account-hub-tile" href="/users/store">
                    <strong>Toko saya</strong>
                    <small>Kelola produk, pesanan, &amp; promosi</small>
                  </a>
                </div>
                <div className="account-actions">
                  <a className="button button-primary" href="/users/profile">
                    Edit profil
                  </a>
                  <a className="button button-outline" href="/products">
                    Mulai belanja
                  </a>
                </div>
              </section>
            )}
            {user.role === "admin" && mode === "admin" && (
              <nav className="commerce-tabs" aria-label="Menu admin">
                <a
                  href="/users/admin"
                  aria-current={
                    !["catalog", "support", "wallet", "flash"].includes(storeTab)
                      ? "page"
                      : undefined
                  }
                >
                  Operasional
                </a>
                <a
                  href="/users/admin?tab=catalog"
                  aria-current={storeTab === "catalog" ? "page" : undefined}
                >
                  Voucher &amp; Kategori
                </a>
                <a
                  href="/users/admin?tab=support"
                  aria-current={storeTab === "support" ? "page" : undefined}
                >
                  Customer Service
                </a>
                <a
                  href="/users/admin?tab=wallet"
                  aria-current={storeTab === "wallet" ? "page" : undefined}
                >
                  Wallet &amp; Penarikan
                </a>
                <a
                  href="/users/admin?tab=flash"
                  aria-current={storeTab === "flash" ? "page" : undefined}
                >
                  Flash Sale
                </a>
              </nav>
            )}
            {user.role === "admin" &&
              mode === "admin" &&
              storeTab === "wallet" && (
                <Suspense fallback={panelFallback}>
                  <WalletAdmin userId={user.id} />
                </Suspense>
              )}
            {user.role === "admin" &&
              mode === "admin" &&
              storeTab === "flash" && (
                <Suspense fallback={panelFallback}>
                  <FlashManagement admin />
                </Suspense>
              )}
            {user.role === "admin" &&
              mode === "admin" &&
              !["catalog", "support", "wallet", "flash"].includes(storeTab) && (
                <section className="account-card admin-welcome">
                  <div>
                    <h2>Operasional marketplace</h2>
                    <p>
                      Pantau pengajuan toko, komplain, dan pesanan masuk secara
                      ringkas. Semua form tambah dan edit dibuka melalui popup.
                    </p>
                  </div>
                  <div className="admin-kpi-strip">
                    <span className="status-pill status-pill-brand">
                      Komplain &amp; refund:{" "}
                      {refundsLoaded ? refunds.length : "..."}
                    </span>
                    <span className="status-pill status-pill-brand">
                      Pengajuan toko:{" "}
                      {requestsLoaded ? requests.length : "..."}
                    </span>
                  </div>
                </section>
              )}
            {mode === "profil" && (
              <section className="account-card account-form">
                {avatarPreview ? (
                  <img
                    className="profile-avatar"
                    src={avatarPreview}
                    alt="Pratinjau foto profil"
                    width="64"
                    height="64"
                  />
                ) : (
                  <ProfileAvatar user={user} />
                )}
                <form
                  className="account-form profile-photo-form"
                  onSubmit={submit(async ({ photo }, form) => {
                    if (
                      !photo?.size ||
                      photo.size > 12 * 1024 * 1024 ||
                      !["image/jpeg", "image/png", "image/webp"].includes(
                        photo.type,
                      )
                    ) {
                      throw new Error(
                        "Pilih foto JPG, PNG, atau WebP maksimal 12 MB.",
                      );
                    }
                    const response = await fetch("/api/profile-photo", {
                      method: "PUT",
                      headers: { "Content-Type": photo.type },
                      body: photo,
                      signal: AbortSignal.timeout(12000),
                    });
                    const result = await response.json();
                    if (!response.ok)
                      throw new Error(
                        result.error || "Foto belum bisa disimpan.",
                      );
                    updateSession({
                      ...session,
                      user: { ...user, avatar_id: result.avatar_id },
                    });
                    setAvatarPreview("");
                    setPhotoName("");
                    form.reset();
                    setStatus("Foto profil disimpan.");
                  })}
                >
                  {avatarPreview ? (
                    <div className="upload-selected-row">
                      <img
                        src={avatarPreview}
                        alt="Pratinjau foto profil"
                        className="upload-selected-thumb"
                        width="52"
                        height="52"
                      />
                      <div className="upload-selected-meta">
                        <strong>{photoName || "Foto siap disimpan"}</strong>
                        <small className="commerce-muted">Klik Simpan foto untuk menerapkan</small>
                      </div>
                      <button
                        type="button"
                        className="text-action"
                        onClick={() => {
                          setAvatarPreview("");
                          setPhotoName("");
                          const inp = document.querySelector('#profile-photo-form input[name="photo"]');
                          if (inp) inp.value = "";
                        }}
                      >
                        Ganti foto
                      </button>
                    </div>
                  ) : null}
                  <label className={`upload-dropzone${avatarPreview ? " sr-only" : ""}`}>
                    <span className="upload-dropzone-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="17 8 12 3 7 8" />
                        <line x1="12" y1="3" x2="12" y2="15" />
                      </svg>
                    </span>
                    <strong>Pilih foto profil</strong>
                    <small>JPG, PNG, atau WebP · maks. 12 MB</small>
                    <input
                      className="sr-only"
                      name="photo"
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      required
                      aria-describedby="photo-hint"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) {
                          setAvatarPreview(URL.createObjectURL(f));
                          setPhotoName(f.name);
                        } else {
                          setAvatarPreview("");
                          setPhotoName("");
                        }
                      }}
                    />
                  </label>
                  <small id="photo-hint">
                    JPG, PNG, atau WebP hingga 12 MB. Foto diperkecil otomatis
                    dan dapat tampil di ulasan pembelianmu.
                  </small>
                  <button className="button button-primary" disabled={busy || !avatarPreview}>
                    Simpan foto
                  </button>
                </form>
                <form
                  id="edit-profile-form"
                  className="account-form"
                  onSubmit={submit(async ({ name, username }) => {
                    const result = await api("/auth/profile", {
                      name,
                      username,
                    });
                    updateSession({ ...session, user: result.user });
                    window.dispatchEvent(
                      new CustomEvent("lapak-serba-ada-session", {
                        detail: result.user,
                      }),
                    );
                    setStatus("Profil disimpan.");
                  })}
                >
                  {input("name", "Nama lengkap", "text", {
                    minLength: 2,
                    maxLength: 80,
                    defaultValue: user.name,
                    autoComplete: "name",
                  })}
                  {input("username", "Username", "text", {
                    minLength: 3,
                    maxLength: 24,
                    pattern: "[A-Za-z0-9_]{3,24}",
                    defaultValue: user.username,
                    autoCapitalize: "none",
                    spellCheck: false,
                  })}
                  <small>
                    Username: 3–24 karakter, huruf, angka, atau garis bawah.
                  </small>
                  <label>
                    Email akun
                    <input type="email" value={user.email} readOnly />
                  </label>
                  <button className="button button-primary" disabled={busy}>
                    Simpan profil
                  </button>
                </form>
              </section>
            )}
            {mode === "profil" && (
              <section className="account-card account-form">
                <h3>Keamanan akun</h3>
                <form
                  className="account-form"
                  onSubmit={submit(async (data, form) => {
                    await api("/auth/change-password", {
                      currentPassword: data.currentPassword,
                      newPassword: data.newPassword,
                      ...(user.totp_enabled ? { totpCode: data.totpCode } : {}),
                    });
                    form.reset();
                    setStatus("Kata sandi berhasil diperbarui.");
                  })}
                >
                  <PasswordField
                    name="currentPassword"
                    label="Kata sandi saat ini"
                    autoComplete="current-password"
                    helper=""
                  />
                  <PasswordField
                    name="newPassword"
                    label="Kata sandi baru"
                    autoComplete="new-password"
                    validateLive
                  />
                  {user.totp_enabled && (
                    <label>
                      Kode Authenticator App (6 digit)
                      <input
                        name="totpCode"
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]{6}"
                        maxLength={6}
                        required
                        placeholder="000000"
                      />
                    </label>
                  )}
                  <button className="button button-outline" disabled={busy}>
                    Ubah kata sandi
                  </button>
                </form>
                <TwoFactorPanel
                  user={user}
                  onUpdateTotp={(enabled) =>
                    updateSession({
                      ...session,
                      user: { ...user, totp_enabled: enabled },
                    })
                  }
                />
              </section>
            )}
            {mode === "profil" && <WhatsAppPanel />}
            {mode === "profil" && (
              <section className="account-card commerce-panel">
                <h3>Rekomendasi produk</h3>
                <button
                  className="button button-outline"
                  disabled={busy}
                  type="button"
                  onClick={() =>
                    run(async () => {
                      await api("/merchandising/activity/reset", {});
                      window.dispatchEvent(
                        new CustomEvent(
                          "lapak-serba-ada-recommendations-reset",
                        ),
                      );
                      setStatus("Riwayat rekomendasi dihapus.");
                    })
                  }
                >
                  Hapus riwayat rekomendasi
                </button>
              </section>
            )}
            {mode === "bantuan" && <SupportPanel />}
            {user && mode === "chat" && (
              <StoreChatPanel user={user} chatSearch={chatSearch} />
            )}
            {mode === "toko" && !storeLoaded && (
              <div
                className="account-card account-loading-card"
                aria-busy="true"
              >
                <span className="sr-only" role="status">
                  Informasi toko sedang disiapkan
                </span>
                <span
                  className="skeleton-block skeleton-line medium"
                  aria-hidden="true"
                ></span>
                <span
                  className="skeleton-block skeleton-line wide"
                  aria-hidden="true"
                />
                <span
                  className="skeleton-block skeleton-button"
                  aria-hidden="true"
                />
              </div>
            )}
            {store &&
              mode === "toko" &&
              (store.store?.status === "approved" ? (
                <Suspense fallback={panelFallback}>
                  <SellerWorkspace
                    data={store}
                    sales={sales}
                    tab={storeTab}
                    fulfillment={
                      <section className="account-card commerce-panel">
                        <Fulfillment
                          sales={sales}
                          loading={!salesLoaded}
                          run={run}
                          submit={submit}
                          refresh={loadSales}
                          busy={busy}
                        />
                      </section>
                    }
                    vouchers={<VoucherPanel products={store.products} />}
                    shipping={
                      <div className="commerce-stack">
                        <section className="account-card commerce-panel">
                          <div className="commerce-heading">
                            <div>
                              <h3>Profil &amp; mode toko</h3>
                              <span
                                className="commerce-badge"
                                data-active={!store.store.holiday_mode}
                              >
                                {store.store.holiday_mode ? "Mode libur" : "Aktif"}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="button button-primary button-sm"
                              onClick={() => setSellerModal("profile")}
                            >
                              Edit profil toko
                            </button>
                          </div>
                          <div className="store-photo-row">
                            {store.store.avatar_id ? (
                              <img
                                className="store-settings-avatar"
                                src={`/cdn/img/s/${encodeURIComponent(store.store.avatar_id)}.webp`}
                                alt="Foto toko"
                                width="64"
                                height="64"
                              />
                            ) : (
                              <span className="store-result-avatar" aria-hidden="true">
                                {String(store.store.name || "T").charAt(0).toUpperCase()}
                              </span>
                            )}
                            <div>
                              <strong>{store.store.name}</strong>
                              <p className="commerce-muted" style={{ margin: "4px 0 0" }}>
                                {store.store.description || "Belum ada deskripsi toko."}
                              </p>
                            </div>
                          </div>
                        </section>
                        <section className="account-card commerce-panel">
                          <div className="commerce-heading">
                            <div>
                              <h3>Alamat asal pengiriman</h3>
                              <span
                                className="commerce-badge"
                                data-active={Boolean(store.store.sender)}
                              >
                                {store.store.sender ? "Tersedia" : "Belum diisi"}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="button button-outline button-sm"
                              onClick={() => setSellerModal("origin")}
                            >
                              {store.store.sender ? "Ubah alamat asal" : "Atur alamat asal"}
                            </button>
                          </div>
                          {store.store.sender ? (
                            <p className="commerce-muted" style={{ margin: 0 }}>
                              {store.store.sender.detail} ·{" "}
                              {[
                                store.store.sender.subdistrict,
                                store.store.sender.district,
                                store.store.sender.city,
                                store.store.sender.province,
                                store.store.sender.postal_code,
                              ]
                                .filter(Boolean)
                                .join(", ")}
                            </p>
                          ) : (
                            <p className="commerce-muted" style={{ margin: 0 }}>
                              Atur alamat asal pengiriman agar ongkos kirim otomatis dihitung saat pembeli checkout.
                            </p>
                          )}
                        </section>
                        {sellerModal === "profile" && (
                          <FormModal
                            title="Edit profil & foto toko"
                            onClose={() => setSellerModal(null)}
                          >
                            <form
                              className="account-form"
                              onSubmit={submit(async ({ storePhoto }, form) => {
                                if (
                                  !storePhoto?.size ||
                                  storePhoto.size > 8 * 1024 * 1024 ||
                                  ![
                                    "image/jpeg",
                                    "image/png",
                                    "image/webp",
                                  ].includes(storePhoto.type)
                                )
                                  throw new Error(
                                    "Pilih foto toko JPG, PNG, atau WebP maksimal 8 MB.",
                                  );
                                const response = await fetch("/api/store/photo", {
                                  method: "PUT",
                                  headers: { "Content-Type": storePhoto.type },
                                  body: storePhoto,
                                  signal: AbortSignal.timeout(12000),
                                });
                                const res = await response.json().catch(() => ({}));
                                if (!response.ok)
                                  throw new Error(
                                    res.error || "Foto toko gagal disimpan.",
                                  );
                                form.reset();
                                setStorePhotoPreview("");
                                setStorePhotoName("");
                                if (res.avatar_id) {
                                  setStore((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          store: {
                                            ...prev.store,
                                            avatar_id: res.avatar_id,
                                          },
                                        }
                                      : prev,
                                  );
                                }
                                await loadStores();
                                setSellerModal(null);
                                setStatus("Foto profil toko berhasil diperbarui.");
                              })}
                            >
                              {storePhotoPreview ? (
                                <div className="upload-selected-row">
                                  <img
                                    src={storePhotoPreview}
                                    alt="Pratinjau foto toko"
                                    className="upload-selected-thumb"
                                    width="52"
                                    height="52"
                                  />
                                  <div className="upload-selected-meta">
                                    <strong>{storePhotoName || "Logo toko siap disimpan"}</strong>
                                    <small className="commerce-muted">Klik Simpan foto toko</small>
                                  </div>
                                  <button
                                    type="button"
                                    className="text-action"
                                    onClick={() => {
                                      setStorePhotoPreview("");
                                      setStorePhotoName("");
                                    }}
                                  >
                                    Ganti foto
                                  </button>
                                </div>
                              ) : null}
                              <label className={`upload-dropzone${storePhotoPreview ? " sr-only" : ""}`}>
                                <strong>Unggah foto profil toko</strong>
                                <small>JPG, PNG, atau WebP · maks. 8 MB</small>
                                <input
                                  className="sr-only"
                                  name="storePhoto"
                                  type="file"
                                  accept="image/jpeg,image/png,image/webp"
                                  required
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) {
                                      setStorePhotoPreview(URL.createObjectURL(f));
                                      setStorePhotoName(f.name);
                                    }
                                  }}
                                />
                              </label>
                              <button
                                className="button button-primary"
                                disabled={busy || !storePhotoPreview}
                              >
                                Simpan foto toko
                              </button>
                            </form>
                            <hr className="security-divider" />
                            <form
                              className="account-form"
                              key={`${store.store.description}-${store.store.holiday_mode}`}
                              onSubmit={submit(async (data) => {
                                await api("/store/settings", {
                                  description: data.description,
                                  holidayMode: data.holidayMode === "on",
                                });
                                await loadStores();
                                setSellerModal(null);
                                setStatus("Pengaturan toko disimpan.");
                              })}
                            >
                              <label>
                                Deskripsi toko
                                <textarea
                                  name="description"
                                  maxLength="300"
                                  rows="3"
                                  required
                                  defaultValue={store.store.description || ""}
                                />
                              </label>
                              <label className="check-field">
                                <input
                                  type="checkbox"
                                  name="holidayMode"
                                  defaultChecked={Boolean(store.store.holiday_mode)}
                                />{" "}
                                Aktifkan mode libur (jeda pesanan baru sementara)
                              </label>
                              <div className="commerce-actions">
                                <button
                                  className="button button-primary"
                                  disabled={busy}
                                >
                                  Simpan profil toko
                                </button>
                                <button
                                  type="button"
                                  className="button button-outline"
                                  onClick={() => setSellerModal(null)}
                                >
                                  Batal
                                </button>
                              </div>
                            </form>
                          </FormModal>
                        )}
                        {sellerModal === "origin" && (
                          <FormModal
                            title="Atur alamat asal pengiriman"
                            wide
                            onClose={() => setSellerModal(null)}
                          >
                            <form
                              className="account-form"
                              onSubmit={submit(async (data) => {
                                assertValidAddress(data);
                                await api("/store/shipping", data);
                                await loadStores();
                                setSellerModal(null);
                                setStatus("Alamat asal disimpan.");
                              })}
                            >
                              <AddressFields
                                key={store.store.sender?.regionCode || "origin"}
                                address={store.store.sender}
                              />
                              <div className="commerce-actions">
                                <button
                                  className="button button-primary"
                                  disabled={busy}
                                >
                                  Simpan alamat asal
                                </button>
                                <button
                                  type="button"
                                  className="button button-outline"
                                  onClick={() => setSellerModal(null)}
                                >
                                  Batal
                                </button>
                              </div>
                            </form>
                          </FormModal>
                        )}
                      </div>
                    }
                  />
                </Suspense>
              ) : (
                <section className="account-card commerce-panel">
                  {store.store?.status === "pending" ? (
                    <>
                      <h2>{store.store.name}</h2>
                      <p>Menunggu persetujuan admin. Kami akan memberi notifikasi setelah ditinjau.</p>
                    </>
                  ) : (
                    <>
                      <h2>
                        {store.store?.status === "rejected"
                          ? "Ajukan ulang toko"
                          : "Buka toko di Lapak Serba Ada"}
                      </h2>
                      {store.store?.status === "rejected" && (
                        <div className="order-complaint-card">
                          <strong>Pengajuan sebelumnya ditolak</strong>
                          {store.store.rejection_reason && (
                            <p>Alasan: {store.store.rejection_reason}</p>
                          )}
                        </div>
                      )}
                      <p className="commerce-muted">
                        Gratis pendaftaran · Komisi platform 5% per transaksi selesai · Dana aman dengan perlindungan escrow 72 jam setelah paket diterima.
                      </p>
                      <div className="store-apply-perks">
                        <div>
                          <strong>Kelola produk fleksibel</strong>
                          <small className="commerce-muted">Tambah variasi, kategori, voucher toko, dan ikut program Flash Sale harian.</small>
                        </div>
                        <div>
                          <strong>Pengiriman &amp; pembayaran lengkap</strong>
                          <small className="commerce-muted">Terintegrasi multi-kurir OngkirHub, QRIS, VA bank, e-wallet, dan pencairan Wallet.</small>
                        </div>
                      </div>
                      <div className="commerce-actions">
                        <button
                          type="button"
                          className="button button-primary"
                          disabled={busy}
                          onClick={() => setStoreApplyOpen(true)}
                        >
                          {store.store?.status === "rejected"
                            ? "Ajukan ulang toko"
                            : "Ajukan buka toko"}
                        </button>
                      </div>
                      {storeApplyOpen && (
                        <FormModal
                          title={
                            store.store?.status === "rejected"
                              ? "Formulir Pengajuan Ulang Toko"
                              : "Formulir Pengajuan Toko Baru"
                          }
                          wide
                          onClose={() => setStoreApplyOpen(false)}
                        >
                          <form
                            className="account-form store-apply-form"
                            onSubmit={submit(async (data) => {
                              await api("/store", data);
                              await loadStores();
                              setStoreApplyOpen(false);
                              setStatus("Pengajuan toko berhasil dikirim dan menunggu persetujuan admin.");
                            })}
                          >
                            <div className="store-apply-grid">
                              {input("name", "Nama toko", "text", {
                                maxLength: 60,
                                placeholder: "Contoh: Studio Nusantara",
                                defaultValue: store.store?.name || "",
                              })}
                              <label>
                                Kategori utama toko
                                <select
                                  name="category"
                                  required
                                  defaultValue={store.store?.sender?.category || "Elektronik"}
                                >
                                  {[
                                    "Elektronik",
                                    "Handphone & Tablet",
                                    "Fashion",
                                    "Pakaian",
                                    "Sepatu",
                                    "Tas & Aksesoris",
                                    "Makanan & Minuman",
                                    "Rumah Tangga",
                                    "Kesehatan & Perawatan",
                                    "Olahraga & Hobi",
                                    "Lainnya",
                                  ].map((cat) => (
                                    <option key={cat} value={cat}>
                                      {cat}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>
                            <label>
                              Deskripsi singkat toko
                              <textarea
                                name="description"
                                required
                                minLength={5}
                                maxLength={300}
                                rows={3}
                                placeholder="Jelaskan jenis produk yang dijual, keunggulan toko, dan jam operasional..."
                                defaultValue={store.store?.description || ""}
                              />
                            </label>
                            <div className="store-apply-grid">
                              {input("contact_name", "Nama penanggung jawab", "text", {
                                maxLength: 60,
                                placeholder: "Nama pemilik / PIC toko",
                                defaultValue: store.store?.sender?.contact_name || user.name || "",
                              })}
                              {input("phone", "Nomor WhatsApp aktif toko", "tel", {
                                maxLength: 20,
                                placeholder: "081234567890",
                                defaultValue: store.store?.sender?.phone || "",
                              })}
                            </div>
                            <div className="store-apply-grid">
                              <label>
                                Bank pencairan (opsional)
                                <select
                                  name="bank_name"
                                  defaultValue={store.store?.sender?.bank_name || ""}
                                >
                                  <option value="">Pilih bank / e-wallet</option>
                                  {["BCA", "BNI", "BRI", "Mandiri", "CIMB Niaga", "Permata", "BSI", "SeaBank", "Jago", "DANA", "GoPay", "OVO"].map((b) => (
                                    <option key={b} value={b}>
                                      {b}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label>
                                Nomor rekening pencairan (opsional)
                                <input
                                  name="bank_account"
                                  type="text"
                                  maxLength={40}
                                  placeholder="Nomor rekening atas nama pemilik"
                                  defaultValue={store.store?.sender?.bank_account || ""}
                                />
                              </label>
                            </div>
                            <fieldset className="store-apply-fieldset">
                              <legend>Alamat asal pengiriman toko</legend>
                              <AddressFields
                                key={store.store?.sender?.regionCode || "apply-origin"}
                                address={store.store?.sender}
                              />
                            </fieldset>
                            <label className="address-default-toggle">
                              <input type="checkbox" name="agreed" required />
                              <span>
                                Saya menyetujui ketentuan penjual Lapak Serba Ada (komisi 5% per transaksi selesai &amp; escrow 72 jam).
                              </span>
                            </label>
                            <div className="commerce-actions">
                              <button
                                className="button button-primary"
                                disabled={busy}
                              >
                                {store.store?.status === "rejected"
                                  ? "Kirim pengajuan ulang"
                                  : "Kirim pengajuan toko"}
                              </button>
                              <button
                                type="button"
                                className="button button-outline"
                                onClick={() => setStoreApplyOpen(false)}
                              >
                                Batal
                              </button>
                            </div>
                          </form>
                        </FormModal>
                      )}
                    </>
                  )}
                </section>
              ))}
            {mode === "toko-editor" && (
              <Suspense fallback={panelFallback}>
                <ProductEditor key={editorId} editorId={editorId} />
              </Suspense>
            )}
            {mode === "wallet" && (
              <Suspense fallback={panelFallback}>
                <WalletPanel totpEnabled={Boolean(user.totp_enabled)} />
              </Suspense>
            )}
            {mode === "affiliate" && (
              <Suspense fallback={panelFallback}>
                <AffiliatePanel />
              </Suspense>
            )}
            {user.role === "admin" &&
              mode === "admin" &&
              storeTab === "catalog" && (
                <div className="commerce-stack">
                  <VoucherPanel />
                  <CategoryAdminPanel />
                </div>
              )}
            {user.role === "admin" &&
              mode === "admin" &&
              storeTab === "support" && (
                <SupportPanel queue userId={user.id} />
              )}
            {user.role === "admin" &&
              mode === "admin" &&
              !["catalog", "support", "wallet", "flash"].includes(storeTab) && (
                <details className="account-card admin-section" open>
                  <summary>
                    Pengajuan toko {requestsLoaded && `(${requests.length})`}
                  </summary>
                  {!requestsLoaded && (
                    <div className="checkout-loading-card" aria-busy="true">
                      <span
                        className="skeleton-block skeleton-line medium"
                        aria-hidden="true"
                      />
                      <span
                        className="skeleton-block skeleton-line wide"
                        aria-hidden="true"
                      />
                    </div>
                  )}
                  {requestsLoaded &&
                    requests.map((store) => (
                      <div className="commerce-record" key={store.owner}>
                        <div>
                          <strong>{store.name}</strong>
                          <p>{store.description}</p>
                          <small className="commerce-muted">
                            Pemohon: {store.owner_name || "-"} ({store.owner_email || "-"})
                            {store.sender?.category ? ` · Kategori: ${store.sender.category}` : ""}
                            {store.sender?.phone ? ` · WA: ${store.sender.phone}` : ""}
                            {store.sender?.location?.city ? ` · ${store.sender.location.city}` : ""}
                            {store.sender?.bank_name && store.sender?.bank_account
                              ? ` · Rek: ${store.sender.bank_name} ${store.sender.bank_account}`
                              : ""}
                            {store.created_at
                              ? ` · ${new Date(store.created_at).toLocaleDateString("id-ID")}`
                              : ""}
                          </small>
                        </div>
                        <div className="commerce-actions">
                          <button
                            className="button button-primary button-sm"
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              run(async () => {
                                await api("/admin/stores/" + store.owner, {
                                  status: "approved",
                                });
                                await loadStores();
                              })
                            }
                          >
                            Setujui
                          </button>
                          <button
                            className="button button-outline button-sm"
                            type="button"
                            disabled={busy}
                            onClick={() => setRejectStoreTarget(store)}
                          >
                            Tolak
                          </button>
                        </div>
                      </div>
                    ))}
                  {requestsLoaded && !requests.length && (
                    <p className="commerce-muted">Belum ada pengajuan menunggu.</p>
                  )}
                </details>
              )}
            {rejectStoreTarget && (
              <FormModal
                title={`Tolak pengajuan · ${rejectStoreTarget.name}`}
                onClose={() => setRejectStoreTarget(null)}
              >
                <form
                  className="account-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const reason = String(
                      new FormData(event.currentTarget).get("reason") || "",
                    ).trim();
                    const target = rejectStoreTarget;
                    run(async () => {
                      await api("/admin/stores/" + target.owner, {
                        status: "rejected",
                        rejectionReason: reason,
                      });
                      setRejectStoreTarget(null);
                      await loadStores();
                      setStatus(`Pengajuan toko "${target.name}" ditolak.`);
                    });
                  }}
                >
                  <label>
                    Alasan penolakan (minimal 5 karakter)
                    <textarea
                      name="reason"
                      rows="3"
                      minLength="5"
                      maxLength="300"
                      required
                      placeholder="Tuliskan alasan agar pemohon dapat memperbaiki pengajuan..."
                    />
                  </label>
                  <div className="commerce-actions">
                    <button className="button button-primary" disabled={busy}>
                      Konfirmasi tolak
                    </button>
                    <button
                      type="button"
                      className="button button-outline"
                      onClick={() => setRejectStoreTarget(null)}
                    >
                      Batal
                    </button>
                  </div>
                </form>
              </FormModal>
            )}
            {user.role === "admin" &&
              mode === "admin" &&
              !["catalog", "support", "wallet", "flash"].includes(storeTab) && (
                <details className="account-card admin-section">
                  <summary>Pesanan toko</summary>
                  <Fulfillment
                    sales={sales}
                    loading={!salesLoaded}
                    run={run}
                    submit={submit}
                    refresh={loadSales}
                    busy={busy}
                  />
                </details>
              )}
            {user.role === "admin" &&
              mode === "admin" &&
              !["catalog", "support", "wallet", "flash"].includes(storeTab) && (
                <details className="account-card admin-section" open>
                  <summary>
                    Komplain dan refund {refundsLoaded && `(${refunds.length})`}
                  </summary>
                  {!refundsLoaded && (
                    <div className="checkout-loading-card" aria-busy="true">
                      <span
                        className="skeleton-block skeleton-line medium"
                        aria-hidden="true"
                      />
                      <span
                        className="skeleton-block skeleton-line wide"
                        aria-hidden="true"
                      />
                    </div>
                  )}
                  {refundsLoaded && !refunds.length && (
                    <p>Belum ada komplain untuk ditinjau.</p>
                  )}
                  {refundsLoaded &&
                    refunds.map((order) => (
                      <AdminRefundCard
                        key={order.id}
                        order={order}
                        busy={busy}
                        onDecide={(payload) =>
                          run(async () => {
                            await api("/checkout/refunds/" + order.id, payload);
                            await loadRefunds();
                            setStatus("Keputusan tercatat.");
                          })
                        }
                      />
                    ))}
                </details>
              )}
            {user && mode === "pesanan" && (
              <section className="account-card order-history">
                <div className="order-toolbar">
                  <label className="order-search">
                    <span className="icon icon-search" aria-hidden="true" />
                    <input
                      type="search"
                      value={orderQuery}
                      onChange={(event) => setOrderQuery(event.target.value)}
                      placeholder="Cari toko, produk, atau nomor pesanan"
                      aria-label="Cari pesanan"
                    />
                  </label>
                  <nav
                    className="order-filter-tabs"
                    aria-label="Filter status pesanan"
                  >
                    {orderFilters.map(([key, label]) => (
                      <button
                        type="button"
                        key={key}
                        aria-pressed={orderFilter === key}
                        onClick={() => setOrderFilter(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </nav>
                </div>
                {!ordersLoaded && (
                  <div className="order-history-skeleton" aria-busy="true">
                    <span className="sr-only" role="status">
                      Daftar pesanan sedang disiapkan
                    </span>
                    {[1, 2, 3].map((item) => (
                      <div
                        key={item}
                        className="checkout-loading-card"
                        aria-hidden="true"
                      >
                        <span className="skeleton-block skeleton-line medium" />
                        <span className="skeleton-block skeleton-line wide" />
                        <span className="skeleton-block skeleton-line short" />
                      </div>
                    ))}
                  </div>
                )}
                {ordersLoaded &&
                  (() => {
                    const pendingGroupsMap = new Map();
                    for (const order of orders) {
                      if (order.status !== "pending") continue;
                      const key = order.payment_id || order.id;
                      if (!pendingGroupsMap.has(key)) {
                        pendingGroupsMap.set(key, {
                          ...order,
                          groupedOrders: [order],
                        });
                      } else {
                        pendingGroupsMap.get(key).groupedOrders.push(order);
                      }
                    }
                    const uniquePending = [...pendingGroupsMap.values()];
                    const visibleOrders = [
                      ...uniquePending,
                      ...orders.filter((order) => order.status !== "pending"),
                    ].filter((order) => {
                      const matchesFilter =
                        orderFilter === "all" ||
                        orderFilterKey(order) === orderFilter;
                      const query = orderQuery
                        .trim()
                        .toLocaleLowerCase("id-ID");
                      const groupRows = order.groupedOrders || [order];
                      const searchable = groupRows
                        .flatMap((row) => [
                          row.shop,
                          row.id,
                          row.payment_id,
                          ...(row.items || []).map((item) => item.name),
                        ])
                        .filter(Boolean)
                        .join(" ")
                        .toLocaleLowerCase("id-ID");
                      return (
                        matchesFilter && (!query || searchable.includes(query))
                      );
                    });
                    if (!visibleOrders.length)
                      return (
                        <p className="order-empty">
                          {orders.length
                            ? "Tidak ada pesanan yang cocok dengan pencarian atau filter ini."
                            : "Belum ada pesanan."}
                        </p>
                      );
                    return visibleOrders.map((order) =>
                      order.status === "pending" ? (
                        <details
                          className="order-card order-pending"
                          key={order.payment_id || order.id}
                        >
                          <summary className="order-card-head">
                            <div className="order-head-main">
                              {order.items?.[0]?.id && (
                                <img
                                  className="order-head-thumb"
                                  src={`/cdn/img/p/${order.items[0].id}-160.webp`}
                                  alt=""
                                  width="48"
                                  height="48"
                                  loading="lazy"
                                />
                              )}
                              <div className="order-head-text">
                                <strong>
                                  Menunggu pembayaran ·{" "}
                                  {(order.groupedOrders || [order])
                                    .map((g) => g.shop)
                                    .join(", ")}
                                </strong>
                                {order.items?.[0]?.name && (
                                  <small className="order-head-product">
                                    {order.items[0].name}
                                    {order.items.length > 1
                                      ? ` + ${order.items.length - 1} produk lain`
                                      : ""}
                                  </small>
                                )}
                                <small>
                                  Batas{" "}
                                  {new Date(order.expires_at).toLocaleString(
                                    "id-ID",
                                    {
                                      timeZone: "Asia/Jakarta",
                                      dateStyle: "medium",
                                      timeStyle: "short",
                                    },
                                  )}{" "}
                                  WIB
                                </small>
                              </div>
                            </div>
                            <strong className="order-list-total">
                              {formatMoney(order.payment_total || order.total)}
                            </strong>
                            <span className="order-status is-pending">
                              Belum dibayar
                            </span>
                          </summary>
                          <div className="order-card-body">
                            {(order.groupedOrders || [order]).map((sub) => (
                              <div key={sub.id} className="pending-suborder">
                                <strong>{sub.shop}</strong>
                                <ul className="checkout-lines">
                                  {(sub.items || []).map((item) => (
                                    <li key={item.variantId || item.id}>
                                      <span>
                                        {item.quantity} × {item.name}
                                        {item.variant
                                          ? ` (${item.variant})`
                                          : ""}
                                      </span>
                                      <strong>
                                        {formatMoney(
                                          item.price * item.quantity,
                                        )}
                                      </strong>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ))}
                            {!order.payment_url && (
                              <p className="order-notice">
                                Tautan pembayaran belum tersedia. Kamu bisa
                                membatalkan pesanan ini lalu mencoba kembali.
                              </p>
                            )}
                            <div className="order-actions">
                              {order.payment_url &&
                                new Date(order.expires_at).getTime() >
                                  Date.now() && (
                                  <a
                                    className="button button-primary"
                                    href={order.payment_url}
                                  >
                                    Lanjutkan pembayaran
                                  </a>
                                )}
                              <button
                                className="button button-outline"
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  run(async () => {
                                    const result = await api(
                                      "/checkout/payments/" +
                                        (order.payment_id || order.id) +
                                        "/cancel",
                                      {},
                                    );
                                    await loadOrders();
                                    setStatus(
                                      result.status === "paid"
                                        ? "Pembayaran sudah terkonfirmasi."
                                        : "Pembayaran ditutup dan stok dikembalikan.",
                                    );
                                  })
                                }
                              >
                                Batalkan pembayaran
                              </button>
                            </div>
                          </div>
                        </details>
                      ) : (
                        <details className="order-card" key={order.id}>
                          <summary className="order-card-head">
                            <div className="order-head-main">
                              {order.items?.[0]?.id && (
                                <img
                                  className="order-head-thumb"
                                  src={`/cdn/img/p/${order.items[0].id}-160.webp`}
                                  alt=""
                                  width="48"
                                  height="48"
                                  loading="lazy"
                                />
                              )}
                              <div className="order-head-text">
                                <strong>{order.shop}</strong>
                                {order.items?.[0]?.name && (
                                  <small className="order-head-product">
                                    {order.items[0].name}
                                    {order.items.length > 1
                                      ? ` + ${order.items.length - 1} produk lain`
                                      : ""}
                                  </small>
                                )}
                                <small>
                                  {new Date(order.created_at).toLocaleDateString(
                                    "id-ID",
                                    { dateStyle: "medium" },
                                  )}
                                </small>
                              </div>
                            </div>
                            <strong className="order-list-total">
                              {formatMoney(order.total)}
                            </strong>
                            <span className={`order-status is-${order.status}`}>
                              {order.completed_at
                                ? "Selesai"
                                : order.shipment_status === "delivered"
                                  ? "Paket diterima"
                                  : paymentLabels[order.status] || order.status}
                            </span>
                          </summary>
                          <div className="order-card-body">
                            {order.status === "paid" && (
                              <ShipmentTracking order={order} />
                            )}
                            <div className="order-items">
                              {order.items.map((item) => (
                                <article
                                  className="order-item"
                                  key={item.variantId || item.id}
                                >
                                  <img
                                    className="order-item-thumb"
                                    src={`/cdn/img/p/${item.id}-160.webp`}
                                    alt=""
                                    width="52"
                                    height="52"
                                    loading="lazy"
                                  />
                                  <div className="order-item-info">
                                    <strong>{item.name}</strong>
                                    {item.variant && (
                                      <small>{item.variant}</small>
                                    )}
                                    <small>
                                      {item.quantity} ×{" "}
                                      {formatMoney(item.price)}
                                    </small>
                                  </div>
                                  <strong className="order-item-total">
                                    {formatMoney(item.quantity * item.price)}
                                  </strong>
                                  {order.shipment_status === "delivered" &&
                                    !(
                                      order.refund_status === "confirmed" &&
                                      order.refund_amount >= order.total
                                    ) &&
                                    (order.reviewed.includes(item.id) ? (
                                      <span className="commerce-badge" data-active="true">
                                        Sudah diulas
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        className="button button-outline button-sm"
                                        onClick={() =>
                                          setReviewTarget({ order, item })
                                        }
                                      >
                                        Tulis ulasan
                                      </button>
                                    ))}
                                </article>
                              ))}
                            </div>
                            <div className="order-summary">
                              {order.shipping_cost !== null && (
                                <p>
                                  <span>Ongkir</span>
                                  <strong>
                                    {formatMoney(order.shipping_cost)}
                                  </strong>
                                </p>
                              )}
                              {order.discount > 0 && (
                                <p>
                                  <span>Diskon voucher</span>
                                  <strong>
                                    −{formatMoney(order.discount)}
                                  </strong>
                                </p>
                              )}
                              <p className="order-total">
                                <span>Total pesanan</span>
                                <strong>{formatMoney(order.total)}</strong>
                              </p>
                            </div>
                            {order.completed_at && (
                              <p className="order-notice order-completed-note">
                                Pesanan selesai{" "}
                                {order.completion_source === "automatic"
                                  ? "(otomatis setelah 72 jam)"
                                  : "(dikonfirmasi pembeli)"}{" "}
                                pada{" "}
                                {new Date(order.completed_at).toLocaleString(
                                  "id-ID",
                                  {
                                    dateStyle: "medium",
                                    timeStyle: "short",
                                    timeZone: "Asia/Jakarta",
                                  },
                                )}{" "}
                                WIB.
                              </p>
                            )}
                            {(order.complaint || order.refund_status) && (
                              <div className="order-complaint-card">
                                <strong>
                                  Status Komplain &amp; Refund:{" "}
                                  {{
                                    review: "Sedang ditinjau admin",
                                    confirmed: "Disetujui",
                                    rejected: "Ditolak",
                                  }[order.refund_status] || "Diajukan"}
                                  {order.refund_amount > 0 &&
                                    ` · ${formatMoney(order.refund_amount)}`}
                                </strong>
                                {order.complaint_category && (
                                  <small className="commerce-muted">
                                    Kategori: {order.complaint_category}
                                  </small>
                                )}
                                {order.complaint && <p>{order.complaint}</p>}
                                {Array.isArray(order.complaint_photos) &&
                                  order.complaint_photos.length > 0 && (
                                    <div className="complaint-photo-grid">
                                      {order.complaint_photos.map((pid) => (
                                        <a
                                          key={pid}
                                          href={`/api/checkout/orders/${order.id}/complaint-photo/${pid}`}
                                          target="_blank"
                                          rel="noreferrer"
                                        >
                                          <img
                                            src={`/api/checkout/orders/${order.id}/complaint-photo/${pid}`}
                                            alt="Bukti komplain"
                                            width="64"
                                            height="64"
                                            loading="lazy"
                                          />
                                        </a>
                                      ))}
                                    </div>
                                  )}
                                {order.refund_reference && (
                                  <small>
                                    {order.refund_status === "rejected"
                                      ? "Alasan keputusan: "
                                      : "Referensi pengembalian: "}
                                    <strong>{order.refund_reference}</strong>
                                  </small>
                                )}
                                {order.refund_status === "confirmed" && (
                                  <small className="commerce-muted">
                                    {order.method === "wallet"
                                      ? "Dana dikembalikan ke saldo Wallet kamu."
                                      : "Pengembalian diproses ke metode pembayaran asal."}
                                    {order.refund_at
                                      ? ` (${new Date(order.refund_at).toLocaleDateString("id-ID")})`
                                      : ""}
                                  </small>
                                )}
                              </div>
                            )}
                            {order.status === "paid" &&
                              order.shipment_status === "delivered" &&
                              !order.completed_at &&
                              order.refund_status !== "review" &&
                              !(
                                order.refund_status === "confirmed" &&
                                order.refund_amount >= order.total
                              ) && (
                                <div className="order-action-banner">
                                  <p>
                                    <strong>Paket sudah diterima.</strong>{" "}
                                    {order.completion_due_at
                                      ? `Pesanan selesai otomatis pada ${new Date(order.completion_due_at).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" })} WIB jika tidak ada komplain.`
                                      : "Periksa paket terlebih dahulu sebelum konfirmasi."}
                                  </p>
                                  <div className="account-actions">
                                    <button
                                      className="button button-primary"
                                      type="button"
                                      disabled={busy}
                                      onClick={() => {
                                        if (
                                          !window.confirm(
                                            "Konfirmasi pesanan sudah diterima dengan baik? Dana akan diteruskan ke penjual dan komplain tidak dapat diajukan lagi.",
                                          )
                                        )
                                          return;
                                        run(async () => {
                                          await api(
                                            `/checkout/orders/${order.id}/received`,
                                            {},
                                          );
                                          await loadOrders();
                                          setStatus(
                                            "Penerimaan pesanan dikonfirmasi.",
                                          );
                                        });
                                      }}
                                    >
                                      Konfirmasi penerimaan
                                    </button>
                                  </div>
                                </div>
                              )}
                            {order.status === "paid" &&
                              !order.completed_at &&
                              !order.complaint &&
                              (!order.completion_due_at ||
                                Date.parse(order.completion_due_at) >
                                  Date.now()) && (
                                <OrderComplaintForm
                                  orderId={order.id}
                                  busy={busy}
                                  onSubmitted={async () => {
                                    await loadOrders();
                                    setStatus(
                                      "Komplain berhasil dikirim dan sedang ditinjau admin.",
                                    );
                                  }}
                                />
                              )}
                          </div>
                        </details>
                      ),
                    );
                  })()}
                {reviewTarget && (
                  <ReviewModal
                    order={reviewTarget.order}
                    item={reviewTarget.item}
                    user={user}
                    onClose={() => setReviewTarget(null)}
                    onSubmitted={async () => {
                      await loadOrders();
                      setStatus("Ulasan berhasil disimpan.");
                    }}
                  />
                )}
              </section>
            )}
            {user && addressMode && (
              <section className="account-card account-form">
                {addresses === null ? (
                  <div className="account-loading-card" aria-busy="true">
                    <span className="sr-only" role="status">
                      Alamat sedang disiapkan
                    </span>
                    <span
                      className="skeleton-block skeleton-line medium"
                      aria-hidden="true"
                    />
                    <span
                      className="skeleton-block skeleton-line wide"
                      aria-hidden="true"
                    />
                    <span
                      className="skeleton-block skeleton-button"
                      aria-hidden="true"
                    />
                  </div>
                ) : (
                  <>
                    <div className="address-heading">
                      <div>
                        <h2>Alamat tersimpan</h2>
                        <small className="commerce-muted">
                          {addresses?.length || 0} / 10 alamat tersimpan
                        </small>
                      </div>
                      {!editing && (addresses?.length || 0) < 10 && (
                        <button
                          type="button"
                          className="button button-primary"
                          onClick={() => setEditing({})}
                        >
                          <span className="icon icon-plus" aria-hidden="true" />
                          Tambah alamat
                        </button>
                      )}
                    </div>
                    {addresses?.map((entry) => (
                      <article className="checkout-store" key={entry.id}>
                        <div className="address-card-head">
                          <strong>{entry.label}</strong>
                          {entry.is_default && (
                            <span className="status-pill status-pill-brand">
                              Alamat utama
                            </span>
                          )}
                        </div>
                        <p>
                          {entry.address.name} · {entry.address.phone}
                        </p>
                        <p>{fullAddressLine(entry.address)}</p>
                        <div className="account-actions">
                          {!entry.is_default && (
                            <button
                              type="button"
                              className="button button-outline"
                              disabled={busy}
                              onClick={() =>
                                run(async () => {
                                  await api(
                                    "/checkout/addresses/" +
                                      entry.id +
                                      "/default",
                                    {},
                                  );
                                  await loadAddresses();
                                  setStatus("Alamat utama diperbarui.");
                                })
                              }
                            >
                              Jadikan utama
                            </button>
                          )}
                          <button
                            type="button"
                            className="button button-outline"
                            disabled={busy}
                            onClick={() => setEditing(entry)}
                          >
                            Ubah
                          </button>
                          <button
                            type="button"
                            className="button button-outline"
                            disabled={busy}
                            onClick={() => {
                              if (
                                !window.confirm(
                                  `Hapus alamat "${entry.label}"?`,
                                )
                              )
                                return;
                              run(async () => {
                                await api(
                                  "/checkout/addresses/" + entry.id + "/remove",
                                  {},
                                );
                                if (editing?.id === entry.id) setEditing(null);
                                await loadAddresses();
                                setStatus("Alamat dihapus.");
                              });
                            }}
                          >
                            Hapus
                          </button>
                        </div>
                      </article>
                    ))}
                    {addresses?.length === 0 && !editing && (
                      <p className="account-empty">
                        <span className="icon icon-house" aria-hidden="true" />
                        Belum ada alamat tersimpan. Tambahkan alamat agar
                        checkout lebih mudah.
                      </p>
                    )}
                    {editing ? (
                      <div
                        className="address-modal-backdrop"
                        onClick={(e) => {
                          if (e.target === e.currentTarget) setEditing(null);
                        }}
                      >
                        <div
                          className="address-modal-dialog"
                          role="dialog"
                          aria-modal="true"
                          aria-labelledby="address-modal-title"
                        >
                          <div className="address-modal-head">
                            <h3 id="address-modal-title">
                              {editing.id ? "Ubah alamat" : "Tambah alamat baru"}
                            </h3>
                            <button
                              type="button"
                              className="text-action"
                              aria-label="Tutup"
                              onClick={() => setEditing(null)}
                            >
                              Tutup
                            </button>
                          </div>
                          <form
                            className="account-form"
                            key={editing.id || "new"}
                            onSubmit={submit(async (data) => {
                              const { label, isDefault, ...address } = data;
                              assertValidAddress(address);
                              await api("/checkout/addresses", {
                                id: editing.id,
                                label,
                                isDefault: isDefault === "on",
                                address,
                              });
                              setEditing(null);
                              await loadAddresses();
                              setStatus("Alamat disimpan.");
                            })}
                          >
                            {input("label", "Label alamat", "text", {
                              maxLength: 30,
                              placeholder: "Rumah",
                              defaultValue: editing.label,
                            })}
                            <AddressFields address={editing.address} />
                            <label className="checkbox-inline">
                              <input
                                type="checkbox"
                                name="isDefault"
                                defaultChecked={Boolean(
                                  editing.is_default || !addresses?.length,
                                )}
                              />{" "}
                              Jadikan alamat utama
                            </label>
                            <div className="commerce-actions">
                              <button
                                className="button button-primary"
                                disabled={busy}
                              >
                                Simpan alamat
                              </button>
                              <button
                                className="button button-outline"
                                type="button"
                                onClick={() => setEditing(null)}
                              >
                                Batal
                              </button>
                            </div>
                          </form>
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            )}
            {user && mode === "notifikasi" && (() => {
              const filteredNotices =
                notifTab === "all"
                  ? notifications
                  : notifications.filter(
                      (n) => notifTimeBucket(n.created_at) === notifTab,
                    );
              const unreadTotal = notifications.filter((n) => !n.read_at).length;
              return (
                <section className="account-card notif-screen">
                  <header className="notif-screen-head">
                    <a
                      className="notif-back-btn"
                      href="/users"
                      aria-label="Kembali ke akun"
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="15 18 9 12 15 6" />
                      </svg>
                    </a>
                    <h2>Notifikasi</h2>
                    <div className="notif-head-right">
                      {notificationsLoaded && unreadTotal > 0 && (
                        <button
                          type="button"
                          className="notif-readall-btn"
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              await api("/notifications/read-all", {});
                              await loadNotifications();
                              window.dispatchEvent(
                                new Event("lapak-serba-ada-notifications-updated"),
                              );
                            })
                          }
                        >
                          Tandai semua dibaca
                        </button>
                      )}
                    </div>
                  </header>

                  <div className="notif-filter-pills" role="tablist" aria-label="Filter waktu notifikasi">
                    {[
                      ["all", "Semua"],
                      ["today", "Hari ini"],
                      ["yesterday", "Kemarin"],
                      ["earlier", "Sebelumnya"],
                    ].map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={notifTab === key}
                        className={`notif-pill${notifTab === key ? " is-active" : ""}`}
                        onClick={() => setNotifTab(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {!notificationsLoaded && (
                    <div className="checkout-loading-card" aria-busy="true">
                      <span className="sr-only" role="status">
                        Notifikasi sedang disiapkan
                      </span>
                      <span className="skeleton-block skeleton-line wide" aria-hidden="true" />
                      <span className="skeleton-block skeleton-line medium" aria-hidden="true" />
                    </div>
                  )}

                  {notificationsLoaded && !filteredNotices.length && (
                    <div className="notif-empty">
                      <span className="notif-icon-circle" aria-hidden="true">
                        <NotifIcon kind="bell" />
                      </span>
                      <p>
                        {notifTab === "all"
                          ? "Belum ada notifikasi."
                          : "Tidak ada notifikasi pada periode ini."}
                      </p>
                    </div>
                  )}

                  {notificationsLoaded && filteredNotices.length > 0 && (
                    <ul className="notif-feed">
                      {filteredNotices.map((notice) => {
                        const meta = notifMeta(notice);
                        const unread = !notice.read_at;
                        const hasLink =
                          notice.href && notice.href !== "/users/notifications";
                        const markRead = () => {
                          if (!unread) return;
                          api("/notifications/read", { id: notice.id })
                            .then(() => {
                              setNotifications((prev) =>
                                prev.map((x) =>
                                  x.id === notice.id
                                    ? { ...x, read_at: new Date().toISOString() }
                                    : x,
                                ),
                              );
                              window.dispatchEvent(
                                new Event("lapak-serba-ada-notifications-updated"),
                              );
                            })
                            .catch(() => {});
                        };
                        return (
                          <li
                            key={notice.id}
                            className={`notif-row${unread ? " is-unread" : ""}`}
                            onClick={markRead}
                          >
                            <span className="notif-icon-circle" aria-hidden="true">
                              <NotifIcon kind={meta.kind} />
                            </span>
                            <div className="notif-row-content">
                              <div className="notif-row-top">
                                <strong>{meta.title}</strong>
                                <time className="notif-row-time">
                                  {notifRelativeTime(notice.created_at)}
                                </time>
                              </div>
                              <p className="notif-row-msg">{notice.message}</p>
                              {hasLink && (
                                <a
                                  className="notif-row-link"
                                  href={notice.href}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    markRead();
                                  }}
                                >
                                  Lihat detail
                                </a>
                              )}
                            </div>
                            <button
                              type="button"
                              className="notif-delete-btn"
                              aria-label="Hapus notifikasi"
                              title="Hapus notifikasi"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                run(async () => {
                                  await fetch(
                                    `/api/notifications/${encodeURIComponent(notice.id)}`,
                                    { method: "DELETE", credentials: "same-origin" },
                                  );
                                  setNotifications((prev) =>
                                    prev.filter((x) => x.id !== notice.id),
                                  );
                                  window.dispatchEvent(
                                    new Event("lapak-serba-ada-notifications-updated"),
                                  );
                                });
                              }}
                            >
                              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <polyline points="3 6 5 6 21 6" />
                                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                <path d="M10 11v6" />
                                <path d="M14 11v6" />
                                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                              </svg>
                              <span>Hapus</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })()}
          </div>
        </div>
      )}
    </>
  );
}

const formatMoney = (amount) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(amount);
let checkoutRoot;
let checkoutKey = 0;

function Checkout({
  groups,
  addresses: initialAddresses,
  methods,
  walletBalance = 0,
  onCreated,
}) {
  const [addresses, setAddresses] = useState(initialAddresses);
  const [quoteStates, setQuoteStates] = useState(() =>
    groups.map(() => ({ loading: false, data: null, error: "" })),
  );
  const [addressId, setAddressId] = useState(addresses[0]?.id || "");
  const [addressForm, setAddressForm] = useState(() =>
    addresses.length ? null : {},
  );
  const [method, setMethod] = useState("");
  const [voucher, setVoucher] = useState(null);
  const [voucherError, setVoucherError] = useState("");
  const [availableVouchers, setAvailableVouchers] = useState([]);
  const [rates, setRates] = useState(() => groups.map(() => 0));
  const [expandedCouriers, setExpandedCouriers] = useState({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState("");
  const [quoteVersion, setQuoteVersion] = useState(0);
  const prevSelectionRef = useRef([]);
  const voucherRef = useRef(null);
  voucherRef.current = voucher;

  async function saveCheckoutAddress(event) {
    event.preventDefault();
    const { label, isDefault, ...address } = Object.fromEntries(
      new FormData(event.currentTarget),
    );
    setBusy(true);
    setStatus("");
    try {
      assertValidAddress(address);
      const saved = await api("/checkout/addresses", {
        id: addressForm?.id,
        label,
        isDefault: isDefault === "on",
        address,
      });
      const options = await api("/checkout/options");
      setAddresses(options.addresses);
      setAddressId(saved.id);
      setAddressForm(null);
      setQuoteVersion((v) => v + 1);
    } catch (error) {
      if (error.status === 401)
        navigate("/users/login?next=/checkout", { replace: true });
      else setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function fetchSingleQuote(index) {
    if (!addressId) return;
    setQuoteStates((prev) =>
      prev.map((entry, idx) =>
        idx === index ? { ...entry, loading: true, error: "" } : entry,
      ),
    );
    try {
      const data = await api("/checkout/quotes", {
        addressId,
        items: groups[index].items.map(({ id, variantId, quantity }) => ({
          id,
          variantId,
          quantity,
        })),
      });
      setQuoteStates((prev) =>
        prev.map((entry, idx) =>
          idx === index ? { loading: false, data, error: "" } : entry,
        ),
      );
      setRates((prev) => prev.map((r, idx) => (idx === index ? 0 : r)));
    } catch (error) {
      if (error.status === 401) {
        navigate("/users/login?next=/checkout", { replace: true });
        return;
      }
      setQuoteStates((prev) =>
        prev.map((entry, idx) =>
          idx === index
            ? { loading: false, data: null, error: error.message }
            : entry,
        ),
      );
    }
  }

  useEffect(() => {
    let current = true;
    setNeedsRefresh(false);
    if (!addressId) {
      setQuoteStates(groups.map(() => ({ loading: false, data: null, error: "" })));
      return;
    }
    setQuoteStates(groups.map(() => ({ loading: true, data: null, error: "" })));
    Promise.allSettled(
      groups.map(({ items }) =>
        api("/checkout/quotes", {
          addressId,
          items: items.map(({ id, variantId, quantity }) => ({
            id,
            variantId,
            quantity,
          })),
        }),
      ),
    ).then(async (settled) => {
      if (!current) return;
      const unauthorized = settled.find(
        (r) => r.status === "rejected" && r.reason?.status === 401,
      );
      if (unauthorized) {
        navigate("/users/login?next=/checkout", { replace: true });
        return;
      }
      const nextStates = settled.map((res) =>
        res.status === "fulfilled"
          ? { loading: false, data: res.value, error: "" }
          : {
              loading: false,
              data: null,
              error: res.reason?.message || "Ongkir belum dapat dihitung.",
            },
      );
      setQuoteStates(nextStates);
      const nextRates = nextStates.map((st, idx) => {
        if (!st.data) return 0;
        const prevChoice = prevSelectionRef.current[idx];
        if (!prevChoice) return 0;
        const matched = st.data.rates.findIndex(
          (r) =>
            r.courierCode === prevChoice.courierCode &&
            r.service === prevChoice.service,
        );
        return matched >= 0 ? matched : 0;
      });
      setRates(nextRates);
      const readyQuotes = nextStates.every((st) => st.data)
        ? nextStates.map((st) => st.data)
        : null;
      if (readyQuotes) {
        const quoteIds = readyQuotes.map(({ quoteId }) => quoteId);
        api("/checkout/available-vouchers", { quoteIds })
          .then(({ vouchers }) => {
            if (current) setAvailableVouchers(vouchers || []);
          })
          .catch(() => {});
        if (voucherRef.current?.code) {
          api("/checkout/voucher", { code: voucherRef.current.code, quoteIds })
            .then((reapplied) => {
              if (current) setVoucher(reapplied);
            })
            .catch(() => {
              if (current) {
                setVoucher(null);
                setRefreshNotice(
                  "Tarif diperbarui dan voucher sebelumnya perlu dicek ulang.",
                );
              }
            });
        }
      } else {
        setAvailableVouchers([]);
      }
    });
    return () => {
      current = false;
    };
  }, [addressId, groups, quoteVersion]);

  const quotes = quoteStates.every((st) => st.data)
    ? quoteStates.map((st) => st.data)
    : null;
  const quoting = quoteStates.some((st) => st.loading);

  useEffect(() => {
    if (!quotes || busy) return;
    const timer = setTimeout(() => {
      prevSelectionRef.current = quotes.map((q, idx) => q.rates[rates[idx]] || null);
      setRefreshNotice("Tarif ongkir diperbarui otomatis agar tetap akurat.");
      setQuoteVersion((version) => version + 1);
    }, 10 * 60000);
    return () => clearTimeout(timer);
  }, [quotes, busy, rates]);

  async function applyVoucherCode(code) {
    if (!quotes || !code) return;
    setBusy(true);
    setVoucherError("");
    try {
      const applied = await api("/checkout/voucher", {
        code,
        quoteIds: quotes.map(({ quoteId }) => quoteId),
      });
      setVoucher(applied);
    } catch (error) {
      if (error.status === 401)
        navigate("/users/login?next=/checkout", { replace: true });
      else setVoucherError(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!quotes || quoting || addressForm) return;
    setBusy(true);
    setStatus("");
    setNeedsRefresh(false);
    try {
      const choices = quotes.map(({ quoteId }, index) => ({
        quoteId,
        rateIndex: rates[index],
      }));
      const order = await api("/checkout/orders", {
        choices,
        method,
        voucherCode: voucher?.code,
      });
      onCreated();
      sessionStorage.setItem("lapakserbada-payment", order.id);
      if (order.url) location.assign(order.url);
      else navigate("/payment/finish?order_id=" + encodeURIComponent(order.id));
    } catch (error) {
      if (error.status === 401)
        navigate("/users/login?next=/checkout", { replace: true });
      else {
        setStatus(error.message);
        if (error.status === 409) setNeedsRefresh(true);
      }
    } finally {
      setBusy(false);
    }
  }

  const selected = addresses.find((entry) => entry.id === addressId);
  const subtotal = groups.reduce((total, group, idx) => {
    const items = quoteStates[idx]?.data?.items || group.items;
    return total + items.reduce((s, item) => s + item.price * item.quantity, 0);
  }, 0);
  const shipping = quotes?.reduce(
    (sum, quote, index) => sum + (quote.rates[rates[index]]?.cost || 0),
    0,
  );
  const grandTotal =
    shipping !== undefined ? subtotal + shipping - (voucher?.discount || 0) : null;
  const walletShortfall =
    grandTotal !== null ? Math.max(0, grandTotal - walletBalance) : 0;

  return (
    <div className="checkout-layout">
      <div className="checkout-main">
        {refreshNotice && (
          <p className="checkout-notice" role="status">
            {refreshNotice}
          </p>
        )}
        <section className="checkout-store">
          <div className="address-card-head">
            <h3>Alamat pengiriman</h3>
            {selected && !addressForm && (
              <div className="checkout-inline-actions">
                <button
                  type="button"
                  className="text-action"
                  disabled={busy}
                  onClick={() => setAddressForm(selected)}
                >
                  Ubah alamat
                </button>
                <button
                  type="button"
                  className="text-action"
                  disabled={busy}
                  onClick={() => setAddressForm({})}
                >
                  Tambah alamat
                </button>
              </div>
            )}
          </div>
          {selected && !addressForm && (
            <>
              {addresses.length > 1 && (
                <label>
                  Pilih alamat tersimpan
                  <select
                    value={addressId}
                    disabled={busy}
                    onChange={(event) => {
                      setAddressId(event.target.value);
                      setVoucher(null);
                      setVoucherError("");
                    }}
                  >
                    {addresses.map(({ id, label, is_default }) => (
                      <option key={id} value={id}>
                        {label}
                        {is_default ? " (Utama)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <p>
                <strong>{selected.label}</strong> · {selected.address.name} ·{" "}
                {selected.address.phone}
              </p>
              <p>{fullAddressLine(selected.address)}</p>
            </>
          )}
          {addressForm && (
            <form
              className="account-form"
              key={addressForm.id || "new-checkout"}
              onSubmit={saveCheckoutAddress}
            >
              {input("label", "Label alamat", "text", {
                maxLength: 30,
                placeholder: "Rumah",
                defaultValue: addressForm.label,
              })}
              <AddressFields address={addressForm.address} />
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  name="isDefault"
                  defaultChecked={Boolean(
                    addressForm.is_default || !addresses.length,
                  )}
                />{" "}
                Jadikan alamat utama
              </label>
              <div className="account-actions">
                <button className="button button-primary" disabled={busy}>
                  Simpan dan gunakan alamat
                </button>
                {selected && (
                  <button
                    type="button"
                    className="text-action"
                    onClick={() => setAddressForm(null)}
                  >
                    Batal
                  </button>
                )}
              </div>
            </form>
          )}
        </section>

        {groups.map(({ shop, items }, index) => {
          const st = quoteStates[index] || { loading: false, data: null, error: "" };
          const displayItems = st.data?.items || items;
          const storeSubtotal = displayItems.reduce(
            (s, i) => s + i.price * i.quantity,
            0,
          );
          const ratesList = st.data?.rates || [];
          const showAll = Boolean(expandedCouriers[index]);
          const visibleRates = showAll ? ratesList : ratesList.slice(0, 4);
          return (
            <section className="checkout-store" key={shop}>
              <div className="address-card-head">
                <h3>{shop}</h3>
                <span className="commerce-muted">
                  Subtotal {formatMoney(storeSubtotal)}
                  {st.data?.totalWeight
                    ? ` · ${st.data.totalWeight >= 1000 ? `${(st.data.totalWeight / 1000).toFixed(1)} kg` : `${st.data.totalWeight} g`}`
                    : ""}
                </span>
              </div>
              <ul className="checkout-lines checkout-items-rich">
                {displayItems.map((item) => {
                  const sourceItem = items.find(
                    (orig) =>
                      orig.id === item.id &&
                      (orig.variantId || null) === (item.variantId || null),
                  );
                  const photoSrc = sourceItem?.photoId
                    ? `/cdn/img/g/${item.id}/${sourceItem.photoId}-160.webp`
                    : `/cdn/img/p/${item.id}-160.webp`;
                  return (
                    <li key={item.variantId || item.id}>
                      <div className="checkout-item-left">
                        <img
                          className="checkout-thumb"
                          src={photoSrc}
                          alt=""
                          width="48"
                          height="48"
                          loading="lazy"
                        />
                        <div>
                          <span>
                            {item.quantity} × {item.name}
                          </span>
                          {item.variant && (
                            <small className="commerce-muted">
                              {item.variant}
                            </small>
                          )}
                          {item.flashId && (
                            <span className="product-flash-label">
                              Flash Sale
                            </span>
                          )}
                        </div>
                      </div>
                      <strong>{formatMoney(item.price * item.quantity)}</strong>
                    </li>
                  );
                })}
              </ul>
              {st.loading && (
                <div className="quote-loading-skeleton" aria-busy="true">
                  <span className="skeleton-block skeleton-line medium"></span>
                  <span className="skeleton-block skeleton-line wide"></span>
                </div>
              )}
              {st.error && (
                <p role="alert" className="checkout-store-error">
                  {st.error}{" "}
                  <button
                    type="button"
                    className="text-action"
                    disabled={busy}
                    onClick={() => fetchSingleQuote(index)}
                  >
                    Coba lagi
                  </button>
                </p>
              )}
              {ratesList.length > 0 && (
                <div className="courier-picker">
                  <span className="courier-picker-label">
                    Pilih kurir pengiriman
                  </span>
                  <div className="courier-cards" role="radiogroup">
                    {visibleRates.map((rate, position) => (
                      <label
                        key={`${rate.code}-${position}`}
                        className={`courier-card${rates[index] === position ? " is-selected" : ""}`}
                      >
                        <input
                          type="radio"
                          name={`courier-${index}`}
                          checked={rates[index] === position}
                          disabled={busy}
                          onChange={() =>
                            setRates((previous) =>
                              previous.map((r, p) =>
                                p === index ? position : r,
                              ),
                            )
                          }
                        />
                        <div className="courier-card-info">
                          <strong>
                            {rate.courier} {rate.service}
                          </strong>
                          {rate.etd && <small>Estimasi {rate.etd}</small>}
                        </div>
                        <strong className="courier-card-cost">
                          {formatMoney(rate.cost)}
                        </strong>
                      </label>
                    ))}
                  </div>
                  {ratesList.length > 4 && (
                    <button
                      type="button"
                      className="text-action"
                      onClick={() =>
                        setExpandedCouriers((prev) => ({
                          ...prev,
                          [index]: !prev[index],
                        }))
                      }
                    >
                      {showAll
                        ? "Tampilkan lebih sedikit"
                        : `Lihat ${ratesList.length - 4} layanan lainnya`}
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>

      <aside className="checkout-aside">
        {quotes && (
          <section className="checkout-store voucher-box">
            <h3>Voucher</h3>
            <small className="commerce-muted">
              Maksimal 1 voucher per transaksi. Produk Flash Sale tidak dihitung.
            </small>
            {voucher ? (
              <div className="subtotal voucher-applied">
                <span>
                  <strong>{voucher.code}</strong> (−
                  {formatMoney(voucher.discount)})
                </span>
                <button
                  type="button"
                  className="text-action"
                  disabled={busy}
                  onClick={() => {
                    setVoucher(null);
                    setVoucherError("");
                  }}
                >
                  Hapus
                </button>
              </div>
            ) : (
              <>
                {availableVouchers.length > 0 && (
                  <div className="voucher-picker-list">
                    {availableVouchers.map((v) => (
                      <button
                        key={v.code}
                        type="button"
                        className={`voucher-picker-item${v.eligible ? "" : " is-ineligible"}`}
                        disabled={busy || !v.eligible}
                        onClick={() => applyVoucherCode(v.code)}
                      >
                        <div>
                          <strong>{v.code}</strong>
                          <small>
                            {v.storeName ? `Toko ${v.storeName}` : "Marketplace"} ·{" "}
                            {v.kind === "fixed"
                              ? `Potongan ${formatMoney(v.value)}`
                              : `Diskon ${v.value}%`}
                            {v.minimum ? ` · Min. ${formatMoney(v.minimum)}` : ""}
                          </small>
                          {!v.eligible && (
                            <small className="voucher-reason">
                              {v.shortfall > 0
                                ? `Tambah ${formatMoney(v.shortfall)} lagi`
                                : v.reason}
                            </small>
                          )}
                        </div>
                        {v.eligible && (
                          <span className="voucher-save">
                            Hemat {formatMoney(v.discount)}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
                <form
                  className="voucher-manual-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const code = String(
                      new FormData(event.currentTarget).get("code") || "",
                    ).trim();
                    applyVoucherCode(code);
                  }}
                >
                  <input
                    name="code"
                    type="text"
                    maxLength={25}
                    placeholder="Masukkan kode voucher"
                    aria-label="Kode voucher"
                    required
                  />
                  <button className="button button-outline" disabled={busy}>
                    Pakai
                  </button>
                </form>
              </>
            )}
            {voucherError && (
              <p className="checkout-inline-error" role="alert">
                {voucherError}
              </p>
            )}
          </section>
        )}

        <section className="checkout-store checkout-summary-card">
          <h3>Ringkasan pembayaran</h3>
          <div className="subtotal">
            <span>Subtotal produk</span>
            <strong>{formatMoney(subtotal)}</strong>
          </div>
          {shipping !== undefined && (
            <>
              <div className="subtotal">
                <span>Total ongkir</span>
                <strong>{formatMoney(shipping)}</strong>
              </div>
              {voucher && (
                <div className="subtotal">
                  <span>Diskon voucher</span>
                  <strong className="text-success">
                    −{formatMoney(voucher.discount)}
                  </strong>
                </div>
              )}
              <div className="subtotal subtotal-grand">
                <span>Total pembayaran</span>
                <strong>{formatMoney(grandTotal)}</strong>
              </div>
            </>
          )}

          <form className="account-form" onSubmit={submit}>
            {quotes && (
              <div className="payment-cards" role="radiogroup" aria-label="Metode pembayaran">
                <span className="courier-picker-label">Metode pembayaran</span>
                {[
                  ["ewallet", "Dompet & E-Wallet"],
                  ["va", "Transfer Virtual Account"],
                  ["other", "Kartu & Gerai Retail"],
                ].map(([groupKey, groupTitle]) => {
                  const groupItems = methods.filter(
                    (m) => (m.group || (m.id === "wallet" ? "ewallet" : "other")) === groupKey,
                  );
                  if (!groupItems.length) return null;
                  return (
                    <div key={groupKey} className="payment-group">
                      <span className="payment-group-title">{groupTitle}</span>
                      {groupItems.map(({ id, label }) => {
                        const isWallet = id === "wallet";
                        const lowBalance = isWallet && walletShortfall > 0;
                        return (
                          <label
                            key={id}
                            className={`payment-option${method === id ? " is-selected" : ""}`}
                          >
                            <input
                              className="payment-radio"
                              type="radio"
                              name="payment-method"
                              value={id}
                              checked={method === id}
                              disabled={busy}
                              onChange={() => setMethod(id)}
                            />
                            <PaymentLogo id={id} />
                            <div className="payment-option-info">
                              <strong>{label}</strong>
                              {isWallet && (
                                <small>
                                  Saldo {formatMoney(walletBalance)}
                                  {lowBalance
                                    ? ` · Kurang ${formatMoney(walletShortfall)}`
                                    : ""}
                                </small>
                              )}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
            {quotes && method === "wallet" && walletShortfall > 0 && (
              <p className="checkout-inline-error">
                Saldo Wallet belum cukup.{" "}
                <a
                  className="text-action"
                  href={`/users/wallet?amount=${Math.max(10000, walletShortfall)}&next=${encodeURIComponent("/checkout")}`}
                >
                  Isi saldo sekarang
                </a>
              </p>
            )}
            {quotes && method && method !== "wallet" && (
              <small className="commerce-muted">
                Batas waktu pembayaran 15 menit setelah pesanan dibuat.
              </small>
            )}
            <button
              className="button button-primary"
              disabled={
                busy ||
                quoting ||
                !quotes ||
                !selected ||
                Boolean(addressForm) ||
                !method ||
                (method === "wallet" && walletShortfall > 0)
              }
            >
              {busy
                ? "Memproses..."
                : method === "wallet"
                  ? "Bayar dengan Wallet"
                  : "Lanjut ke pembayaran"}
            </button>
          </form>
          {status && (
            <div className="checkout-inline-error" role="alert">
              <p>{status}</p>
              {needsRefresh && (
                <button
                  type="button"
                  className="button button-outline"
                  disabled={busy}
                  onClick={() => {
                    setStatus("");
                    setNeedsRefresh(false);
                    setQuoteVersion((v) => v + 1);
                  }}
                >
                  Perbarui tarif &amp; stok
                </button>
              )}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}

export function mountCheckout(groups, options = {}) {
  checkoutRoot ||= createRoot(document.querySelector("#checkout-app"));
  checkoutRoot.render(
    groups.length ? (
      <Checkout groups={groups} {...options} key={++checkoutKey} />
    ) : (
      <div className="account-form">
        <p>Pilih toko dari keranjang untuk melanjutkan.</p>
        <a className="button button-outline" href="/cart">
          Buka keranjang
        </a>
      </div>
    ),
  );
}

export function mountCheckoutLoading() {
  checkoutRoot ||= createRoot(document.querySelector("#checkout-app"));
  checkoutRoot.render(
    <div className="checkout-loading" aria-busy="true">
      <span className="sr-only" role="status">
        Ringkasan checkout sedang disiapkan
      </span>
      {[1, 2, 3].map((item) => (
        <section
          key={item}
          className="checkout-loading-card"
          aria-hidden="true"
        >
          <span className="skeleton-block skeleton-line medium"></span>
          <span className="skeleton-block skeleton-line wide"></span>
          <span className="skeleton-block skeleton-line short"></span>
        </section>
      ))}
    </div>,
  );
}

export function mountCheckoutFailed(message) {
  checkoutRoot ||= createRoot(document.querySelector("#checkout-app"));
  checkoutRoot.render(
    <div className="account-card" role="alert">
      <p>{message}</p>
      <a className="button button-outline" href="/cart">
        Kembali ke keranjang
      </a>
    </div>,
  );
}

const paymentStatusLabels = {
  pending: "Menunggu pembayaran",
  paid: "Pembayaran berhasil",
  cancelled: "Pembayaran dibatalkan",
  expired: "Pembayaran kedaluwarsa",
  failed: "Pembayaran gagal",
};

function PaymentStatus({ id }) {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkTick, setCheckTick] = useState(0);
  const [remainingText, setRemainingText] = useState("");

  useEffect(() => {
    if (!id) return;
    let current = true;
    let timer;
    let tries = 0;
    async function load() {
      try {
        const result = await api(
          "/checkout/payments/" + encodeURIComponent(id) + "/status",
        );
        if (!current) return;
        setData(result);
        setStatus("");
        const shipmentPending =
          result.status === "paid" &&
          result.orders?.some((order) => !order.shipment_id);
        if (
          (!["paid", "cancelled", "expired", "failed"].includes(
            result.status,
          ) ||
            shipmentPending) &&
          tries++ < 24
        ) {
          timer = setTimeout(load, 5000);
        }
      } catch (error) {
        if (!current) return;
        if (error.status === 401) {
          navigate(
            "/users/login?next=" +
              encodeURIComponent(location.pathname + location.search),
            { replace: true },
          );
          return;
        }
        setStatus(error.message);
        if (error.status !== 404 && tries++ < 6) timer = setTimeout(load, 5000);
      }
    }
    load();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, checkTick]);

  useEffect(() => {
    if (data?.status !== "pending" || !data?.expiresAt) {
      setRemainingText("");
      return;
    }
    const update = () => {
      const secs = Math.max(
        0,
        Math.ceil((Date.parse(data.expiresAt) - Date.now()) / 1000),
      );
      if (!secs) {
        setRemainingText("Waktu pembayaran habis");
        return;
      }
      const m = Math.floor(secs / 60);
      const s = secs % 60;
      setRemainingText(
        `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`,
      );
    };
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [data?.status, data?.expiresAt]);

  async function cancelCurrentPayment() {
    if (!window.confirm("Batalkan pembayaran ini? Stok akan dikembalikan."))
      return;
    setBusy(true);
    setStatus("");
    try {
      await api("/checkout/payments/" + encodeURIComponent(id) + "/cancel", {});
      setCheckTick((t) => t + 1);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }

  function restoreToCart() {
    const items = (data?.orders || []).flatMap((o) =>
      (o.items || []).map(({ id: pid, variantId, quantity }) => ({
        id: pid,
        variantId: variantId || null,
        quantity,
      })),
    );
    window.dispatchEvent(
      new CustomEvent("lapak-serba-ada-restore-cart", { detail: items }),
    );
  }

  if (!id)
    return (
      <section className="account-card account-form">
        <p>Kami tidak menemukan transaksi yang sedang diproses.</p>
        <div className="account-actions">
          <a className="button button-primary" href="/users/orders">
            Lihat pesanan saya
          </a>
          <a className="button button-outline" href="/products">
            Lanjut belanja
          </a>
        </div>
      </section>
    );

  const allHaveShipment =
    data?.status === "paid" &&
    data?.orders?.length > 0 &&
    data.orders.every((o) => o.shipment_id || o.awb);

  return (
    <div className="account-form">
      {!data ? (
        <section
          className="account-card payment-loading-skeleton"
          aria-busy="true"
        >
          <span className="sr-only" role="status">
            Status pembayaran sedang diperiksa
          </span>
          <span
            className="skeleton-block skeleton-line medium"
            aria-hidden="true"
          ></span>
          <span
            className="skeleton-block skeleton-line short"
            aria-hidden="true"
          ></span>
          <span
            className="skeleton-block skeleton-button"
            aria-hidden="true"
          ></span>
          {status && <p role="alert">{status}</p>}
        </section>
      ) : (
        <section
          className={"account-card payment-status status-" + data.status}
        >
          <p className="payment-badge" role="status">
            {paymentStatusLabels[data.status] || data.status}
          </p>
          <p>
            Total pembayaran <strong>{formatMoney(data.total)}</strong>
          </p>
          {data.status === "pending" && remainingText && (
            <p className="commerce-muted">
              Sisa waktu bayar: <strong>{remainingText}</strong>
            </p>
          )}
          {data?.status === "pending" && (
            <div className="account-actions">
              {data.paymentUrl && (
                <a className="button button-primary" href={data.paymentUrl}>
                  Lanjutkan pembayaran
                </a>
              )}
              <button
                type="button"
                className="button button-outline"
                disabled={busy}
                onClick={() => setCheckTick((t) => t + 1)}
              >
                Periksa status sekarang
              </button>
              <button
                type="button"
                className="text-action"
                disabled={busy}
                onClick={cancelCurrentPayment}
              >
                Batalkan pembayaran
              </button>
            </div>
          )}
          {data?.status === "paid" && (
            <p>
              {allHaveShipment
                ? "Pembayaran berhasil dan resi pengiriman sudah diterbitkan. Pantau pergerakan paket di rincian pesanan."
                : "Pembayaran berhasil. Resi pengiriman sedang disiapkan otomatis dan status paket akan muncul di rincian pesanan."}
            </p>
          )}
          {data && ["cancelled", "expired", "failed"].includes(data.status) && (
            <>
              <p>
                Stok produk sudah dikembalikan. Kamu bisa memasukkan kembali
                barang ke keranjang untuk memesan ulang.
              </p>
              <button
                type="button"
                className="button button-primary"
                onClick={restoreToCart}
              >
                Masukkan kembali ke keranjang
              </button>
            </>
          )}
          {status && <p role="alert">{status}</p>}
        </section>
      )}
      {data?.orders?.length > 0 && (
        <section className="account-card account-form">
          <h2>Rincian pesanan</h2>
          {data.orders.map((order) => (
            <article key={order.id} className="checkout-store">
              <strong>
                {order.shop} · {formatMoney(order.total)}
              </strong>
              <p>{paymentLabels[order.status] || order.status}</p>
              {order.status === "paid" && <ShipmentTracking order={order} />}
              <ul className="checkout-lines">
                {(order.items || []).map((item) => (
                  <li key={item.variantId || item.id}>
                    <span>
                      {item.quantity} × {item.name}
                      {item.variant ? ` (${item.variant})` : ""}
                    </span>
                    <strong>{formatMoney(item.price * item.quantity)}</strong>
                  </li>
                ))}
                {Number(order.shipping_cost) > 0 && (
                  <li>
                    <span>Ongkos kirim</span>
                    <span>{formatMoney(order.shipping_cost)}</span>
                  </li>
                )}
                {Number(order.discount) > 0 && (
                  <li>
                    <span>Diskon voucher</span>
                    <span className="text-success">
                      −{formatMoney(order.discount)}
                    </span>
                  </li>
                )}
              </ul>
            </article>
          ))}
        </section>
      )}
      <div className="account-actions">
        <a className="button button-outline" href="/users/orders">
          Lihat semua pesanan
        </a>
        <a className="button button-outline" href="/products">
          Lanjut belanja
        </a>
      </div>
    </div>
  );
}

let paymentRoot;
export function mountPayment(id) {
  paymentRoot ||= createRoot(document.querySelector("#payment-app"));
  paymentRoot.render(
    <PanelErrorBoundary resetKey={id || "empty"}>
      <PaymentStatus id={id} key={id || "empty"} />
    </PanelErrorBoundary>,
  );
}

export function mountAccount(mode = "masuk", nextPath = "", options = {}) {
  root ||= createRoot(document.querySelector("#account-app"));
  const resetKey = `${mode}:${options.storeTab || ""}:${options.editorId || ""}`;
  root.render(
    <PanelErrorBoundary resetKey={resetKey}>
      <Account mode={mode} nextPath={nextPath} {...options} />
    </PanelErrorBoundary>,
  );
}

let digitalRoot;
export function mountDigitalServices(slug, testStatus = null) {
  if (slug === null) {
    digitalRoot?.render(null);
    return;
  }
  digitalRoot ||= createRoot(document.querySelector("#digital-app"));
  digitalRoot.render(
    <PanelErrorBoundary resetKey={`${slug}:${testStatus}`}>
      <Suspense fallback={panelFallback}>
        <DigitalServices
          slug={slug}
          testStatus={testStatus}
          key={`${slug}:${testStatus}`}
        />
      </Suspense>
    </PanelErrorBoundary>,
  );
}
