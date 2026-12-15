import "./views.css";
import React, { useEffect, useRef, useState } from "react";
import { api } from "./client-api.js";
import { navigate } from "./router.js";
import { formatMoney, renderProductView } from "./product-view.js";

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
const storeUrl = "/users/store";
const productListUrl = storeUrl + "?tab=products";
const editorUrl = storeUrl + "/products/";
const filters = {
  all: "Semua",
  active: "Aktif",
  draft: "Draf",
  empty: "Habis",
  inactive: "Nonaktif",
};
const sections = {
  overview: "Ringkasan",
  products: "Produk",
  orders: "Pesanan",
  promotions: "Promosi",
  settings: "Pengaturan",
};
const empty = {
  name: "",
  description: "",
  category: "",
  price: null,
  stock: null,
  weight: null,
  axes: [],
  variants: [],
  photos: [],
  affiliateEnabled: false,
  active: true,
  baseVersion: 0,
};

function matches(product, selected) {
  switch (selected) {
    case "active":
      return product.published && product.active;
    case "draft":
      return product.has_draft;
    case "empty":
      return product.published && product.active && product.stock === 0;
    case "low":
      return product.published && product.active && product.stock <= 5;
    case "inactive":
      return product.published && !product.active;
    default:
      return true;
  }
}

export function SellerWorkspace({
  data,
  sales,
  tab,
  fulfillment,
  shipping,
  vouchers,
}) {
  const activeTab = sections[tab] ? tab : "overview";
  const [balance, setBalance] = useState(null);
  const [held, setHeld] = useState(null);
  const [items, setItems] = useState(data.products);
  const [togglingId, setTogglingId] = useState(null);
  const [productNotice, setProductNotice] = useState("");
  const [filter, setFilter] = useState(
    () => sessionStorage.getItem("lsa-seller-product-filter") || "all",
  );
  const [term, setTerm] = useState(
    () => sessionStorage.getItem("lsa-seller-product-search") || "",
  );
  const previousTab = useRef(null);
  const store = data.store;
  const products = items;
  useEffect(() => {
    setItems(data.products);
  }, [data.products]);
  const ready = sales.filter(
    (order) =>
      !order.refund_status &&
      !order.completed_at &&
      [null, "submitting", "booked", "awb_ready"].includes(
        order.shipment_status,
      ),
  );
  const low = products.filter((product) => matches(product, "low")).length;
  const drafts = products.filter((product) => product.has_draft).length;
  const visible = products.filter(
    (product) =>
      matches(product, filter) &&
      product.name
        .toLocaleLowerCase("id")
        .includes(term.trim().toLocaleLowerCase("id")),
  );

  useEffect(() => {
    if (activeTab !== "overview") return;
    api("/wallet")
      .then((wallet) => {
        setBalance(wallet.balance);
        setHeld(wallet.held ?? 0);
      })
      .catch(() => {});
  }, [activeTab]);

  async function toggleProductActive(product) {
    setTogglingId(product.id);
    setProductNotice("");
    try {
      const next = await api(`/store/drafts/${product.id}/toggle-active`, {});
      setItems((prev) =>
        prev.map((entry) =>
          entry.id === product.id ? { ...entry, active: next.active } : entry,
        ),
      );
      setProductNotice(
        `${product.name} ${next.active ? "diaktifkan di katalog." : "dinonaktifkan dari katalog."}`,
      );
    } catch (error) {
      setProductNotice(error.message);
    } finally {
      setTogglingId(null);
    }
  }

  useEffect(() => {
    if (activeTab === "products" && previousTab.current !== "products") {
      const scroll = Number(
        sessionStorage.getItem("lsa-seller-product-scroll"),
      );
      if (scroll > 0) requestAnimationFrame(() => window.scrollTo(0, scroll));
    }
    previousTab.current = activeTab;
  }, [activeTab]);

  function chooseFilter(next) {
    setFilter(next);
    sessionStorage.setItem("lsa-seller-product-filter", next);
    sessionStorage.removeItem("lsa-seller-product-scroll");
  }

  function jumpToProducts(value) {
    chooseFilter(value);
    setTerm("");
    sessionStorage.removeItem("lsa-seller-product-search");
    navigate(productListUrl);
  }

  return (
    <div className="seller-workspace">
      <header className="seller-cover account-card">
        <div className="seller-cover-brand">
          {store.avatar_id ? (
            <img
              className="store-settings-avatar"
              src={`/cdn/img/s/${encodeURIComponent(store.avatar_id)}.webp`}
              alt={store.name}
              width="56"
              height="56"
            />
          ) : (
            <span className="store-result-avatar" aria-hidden="true">
              {String(store.name || "T").charAt(0).toUpperCase()}
            </span>
          )}
          <div>
            <h2>{store.name}</h2>
            <p>
              {store.holiday_mode
                ? "Toko sedang libur (checkout dijeda)"
                : "Toko aktif"}
            </p>
          </div>
        </div>
        <div className="commerce-actions">
          <a
            className="button button-outline"
            href={`/store/${encodeURIComponent(store.name)}`}
          >
            Lihat toko
          </a>
          <a className="button button-primary" href={editorUrl + "new"}>
            Tambah produk
          </a>
        </div>
      </header>
      {(!store.sender || !products.length) && (
        <section className="account-card seller-onboarding">
          <h3>Lengkapi persiapan toko</h3>
          <div className="seller-onboarding-steps">
            <a
              className="seller-onboarding-step"
              data-done={Boolean(store.sender)}
              href={`${storeUrl}?tab=settings`}
            >
              <strong>
                {store.sender
                  ? "Alamat asal pengiriman aktif"
                  : "1. Atur alamat asal pengiriman"}
              </strong>
              <span>
                {store.sender
                  ? `${store.sender.district || "Terisi"} · ${store.sender.postal_code || ""}`
                  : "Wajib sebelum pembeli dapat menghitung ongkos kirim."}
              </span>
            </a>
            <a
              className="seller-onboarding-step"
              data-done={products.length > 0}
              href={editorUrl + "new"}
            >
              <strong>
                {products.length > 0
                  ? `${products.length} produk terdaftar`
                  : "2. Tambah produk pertama"}
              </strong>
              <span>
                {products.length > 0
                  ? "Kelola stok, variasi, dan foto di tab Produk."
                  : "Unggah foto, atur harga, dan terbitkan ke katalog."}
              </span>
            </a>
          </div>
        </section>
      )}
      <nav className="commerce-tabs" aria-label="Kelola toko">
        {Object.entries(sections).map(([key, label]) => (
          <a
            key={key}
            href={key === "overview" ? storeUrl : `${storeUrl}?tab=${key}`}
            aria-current={key === activeTab ? "page" : undefined}
          >
            {label}
          </a>
        ))}
      </nav>
      {activeTab === "overview" && (
        <>
          <div className="seller-metrics">
            <a href={`${storeUrl}?tab=orders`}>
              <span>Pesanan perlu diproses</span>
              <strong>{ready.length}</strong>
            </a>
            <button type="button" onClick={() => jumpToProducts("low")}>
              <span>Stok menipis</span>
              <strong>{low}</strong>
            </button>
            <button type="button" onClick={() => jumpToProducts("draft")}>
              <span>Draf produk</span>
              <strong>{drafts}</strong>
            </button>
            <a href="/users/wallet">
              <span>Saldo tersedia</span>
              <strong>
                {balance === null ? "Lihat Wallet" : formatMoney(balance)}
              </strong>
            </a>
            <a href="/users/wallet">
              <span>Dana ditahan (escrow)</span>
              <strong>
                {held === null ? "-" : formatMoney(held)}
              </strong>
            </a>
          </div>
          <section className="account-card seller-recent">
            <div className="commerce-heading">
              <h3>Pesanan terbaru</h3>
              <a className="text-action" href={`${storeUrl}?tab=orders`}>
                Lihat semua pesanan
              </a>
            </div>
            {sales.length ? (
              <ul>
                {sales.slice(0, 5).map((order) => (
                  <li key={order.id}>
                    <a
                      className="seller-recent-link"
                      href={`${storeUrl}?tab=orders`}
                    >
                      <div>
                        <strong>{order.items[0]?.name || "Pesanan"}</strong>
                        <small>
                          #{order.id.slice(0, 8).toUpperCase()} ·{" "}
                          {formatMoney(order.total || 0)}
                        </small>
                      </div>
                      <span className="commerce-badge">
                        {order.refund_status
                          ? "Kendala / Refund"
                          : order.completed_at
                            ? "Selesai"
                            : order.awb
                              ? "Resi tersedia"
                              : "Perlu diproses"}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="commerce-muted">Belum ada pesanan masuk.</p>
            )}
            {!products.length && (
              <a className="button button-primary" href={editorUrl + "new"}>
                Tambah produk pertama
              </a>
            )}
          </section>
        </>
      )}
      {activeTab === "products" && (
        <section className="account-card seller-products">
          <div className="commerce-heading">
            <h3>Produk toko</h3>
            <span className="commerce-muted">{visible.length} produk</span>
          </div>
          <div className="seller-product-tools">
            <label>
              Cari produk
              <input
                type="search"
                value={term}
                onChange={(event) => {
                  setTerm(event.target.value);
                  sessionStorage.setItem(
                    "lsa-seller-product-search",
                    event.target.value,
                  );
                }}
                placeholder="Nama produk"
              />
            </label>
            <label>
              Status
              <select
                value={filter}
                onChange={(event) => chooseFilter(event.target.value)}
              >
                {Object.entries({ ...filters, low: "Stok menipis" }).map(
                  ([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ),
                )}
              </select>
            </label>
          </div>
          {productNotice && (
            <p className="commerce-message" role="status">
              {productNotice}
            </p>
          )}
          {visible.length ? (
            <div className="seller-product-list" role="list">
              {visible.map((product) => (
                <article className="seller-product-row" key={product.id}>
                  {product.published && product.active ? (
                    <img
                      src={`/cdn/img/p/${product.id}-320.webp`}
                      alt=""
                      loading="lazy"
                      width="56"
                      height="56"
                    />
                  ) : product.photo_id ? (
                    <img
                      src={`/api/store/drafts/${product.id}/photos/${product.photo_id}?w=160`}
                      alt=""
                      loading="lazy"
                      width="56"
                      height="56"
                    />
                  ) : (
                    <span
                      className="seller-product-placeholder icon icon-bag"
                      aria-hidden="true"
                    />
                  )}
                  <div className="seller-product-info">
                    <strong>{product.name}</strong>
                    <small>
                      {product.published
                        ? formatMoney(product.price) +
                          (product.max_price > product.price
                            ? ` sampai ${formatMoney(product.max_price)}`
                            : "")
                        : "Belum diterbitkan"}
                      {product.published && product.sold > 0
                        ? ` · ${product.sold} terjual`
                        : ""}
                      {product.rating > 0
                        ? ` · ★ ${Number(product.rating).toFixed(1)}`
                        : ""}
                      {product.affiliate_enabled ? " · Affiliate 3%" : ""}
                    </small>
                  </div>
                  <span className="seller-product-stock">
                    {product.published ? `Stok ${product.stock}` : ""}
                  </span>
                  <span className="commerce-badge" data-active={product.active}>
                    {!product.published
                      ? "Draf"
                      : !product.active
                        ? "Nonaktif"
                        : !product.stock
                          ? "Habis"
                          : "Aktif"}
                  </span>
                  <div className="commerce-actions">
                    {product.published && (
                      <button
                        type="button"
                        className="button button-outline button-sm"
                        disabled={togglingId === product.id}
                        onClick={() => toggleProductActive(product)}
                      >
                        {product.active ? "Nonaktifkan" : "Aktifkan"}
                      </button>
                    )}
                    <a
                      className="button button-outline"
                      href={editorUrl + product.id}
                      onClick={() =>
                        sessionStorage.setItem(
                          "lsa-seller-product-scroll",
                          String(window.scrollY),
                        )
                      }
                    >
                      {product.has_draft ? "Lanjutkan draf" : "Edit"}
                    </a>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="commerce-empty">
              <p>
                {products.length
                  ? "Produk tidak ditemukan pada filter ini."
                  : "Belum ada produk di tokomu."}
              </p>
              {!products.length && (
                <a className="button button-primary" href={editorUrl + "new"}>
                  Tambah produk pertama
                </a>
              )}
            </div>
          )}
        </section>
      )}
      {activeTab === "orders" && fulfillment}
      {activeTab === "settings" && shipping}
      {activeTab === "promotions" && (
        <>
          <FlashManagement products={products} />
          {vouchers}
        </>
      )}
    </div>
  );
}

export function FlashManagement({ products = [], admin = false }) {
  const [rows, setRows] = useState(null);
  const [program, setProgram] = useState(null);
  const [selection, setSelection] = useState("");
  const [variantId, setVariantId] = useState("");
  const [promoPrice, setPromoPrice] = useState("");
  const [promoQuota, setPromoQuota] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [proposeOpen, setProposeOpen] = useState(false);
  const [reviewRow, setReviewRow] = useState(null);
  const item = products.find((entry) => String(entry.id) === selection);
  const chosenVariant = item?.variants?.find(
    (entry) => String(entry.id) === variantId,
  );
  const regularPrice = chosenVariant ? chosenVariant.price : item?.price || 0;
  const maxQuota = chosenVariant ? chosenVariant.stock : item?.stock || 0;
  const discountPct =
    regularPrice > 0 && Number(promoPrice) > 0 && Number(promoPrice) < regularPrice
      ? Math.round(((regularPrice - Number(promoPrice)) / regularPrice) * 100)
      : 0;
  const load = () =>
    Promise.all([
      api("/merchandising/flash-sale/manage").then(({ requests }) =>
        setRows(requests),
      ),
      !admin
        ? api("/merchandising/flash-sale/program")
            .then(setProgram)
            .catch(() => {})
        : Promise.resolve(),
    ]);
  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  async function updateProgram(payload) {
    setBusy(true);
    setMessage("");
    try {
      await api("/merchandising/flash-sale/program", payload);
      const next = await api("/merchandising/flash-sale/program");
      setProgram(next);
      setMessage("Pengaturan program Flash Sale harian disimpan.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancelRequest(id) {
    if (!window.confirm("Batalkan pengajuan Flash Sale ini?")) return;
    setBusy(true);
    setMessage("");
    try {
      await api(`/merchandising/flash-sale/${id}/cancel`, {});
      await load();
      setMessage("Pengajuan Flash Sale dibatalkan.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function decideRow(id, status, startsAt = null, endsAt = null) {
    setBusy(true);
    setMessage("");
    try {
      await api(`/merchandising/flash-sale/${id}/decision`, {
        status,
        startsAt,
        endsAt,
      });
      await load();
      setMessage("Keputusan disimpan.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event, id) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    setBusy(true);
    setMessage("");
    try {
      if (admin) {
        const status = event.nativeEvent?.submitter?.value || "approved";
        if (status === "approved" && (!values.startsAt || !values.endsAt))
          throw new Error("Isi awal dan akhir Flash Sale.");
        await api(`/merchandising/flash-sale/${id}/decision`, {
          status,
          startsAt: values.startsAt
            ? new Date(values.startsAt).toISOString()
            : null,
          endsAt: values.endsAt ? new Date(values.endsAt).toISOString() : null,
        });
        setReviewRow(null);
      } else {
        await api("/merchandising/flash-sale", {
          product: Number(values.product),
          variantId: values.variant || null,
          price: Number(values.price),
          quota: Number(values.quota),
        });
        setSelection("");
        setVariantId("");
        setPromoPrice("");
        setPromoQuota("");
        setProposeOpen(false);
      }
      await load();
      setMessage(admin ? "Keputusan disimpan." : "Flash Sale diajukan.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  const visibleRows = (rows || []).filter((row) =>
    statusFilter === "all" ? true : row.status === statusFilter,
  );

  return (
    <section className="account-card commerce-panel">
      <div className="commerce-heading">
        <h3>{admin ? "Pengajuan Flash Sale" : "Flash Sale"}</h3>
        {!admin && (
          <button
            type="button"
            className="button button-primary button-sm"
            onClick={() => setProposeOpen(true)}
          >
            + Ajukan Flash Sale
          </button>
        )}
      </div>
      {!admin && program && (
        <div className="flash-program-box">
          <div className="commerce-heading">
            <div>
              <strong>Program Flash Sale Harian (Rotasi Otomatis per 4 Jam)</strong>
              <small className="commerce-muted" style={{ display: "block" }}>
                Aktifkan program lalu pilih produk di bawah agar otomatis dijadwalkan setiap hari.
              </small>
            </div>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={Boolean(program.enabled)}
                disabled={busy}
                onChange={(e) => updateProgram({ enabled: e.target.checked })}
              />
              <span>{program.enabled ? "Aktif" : "Nonaktif"}</span>
            </label>
          </div>
          {program.enabled && (
            <div className="flash-program-list">
              {(program.products || []).slice(0, 20).map((p) => (
                <div key={p.id} className="flash-program-row">
                  <label className="checkbox-inline" style={{ flex: 1 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(p.flash_sale_opt_in)}
                      disabled={busy}
                      onChange={(e) =>
                        updateProgram({
                          productId: p.id,
                          optIn: e.target.checked,
                          discountPct: p.flash_sale_discount_pct || 15,
                        })
                      }
                    />
                    <span>
                      <strong>{p.name}</strong> · {formatMoney(p.price)}
                    </span>
                  </label>
                  <select
                    aria-label={`Diskon ${p.name}`}
                    value={p.flash_sale_discount_pct || 15}
                    disabled={busy || !p.flash_sale_opt_in}
                    onChange={(e) =>
                      updateProgram({
                        productId: p.id,
                        optIn: true,
                        discountPct: Number(e.target.value),
                      })
                    }
                  >
                    {[10, 15, 20, 25, 30, 40, 50].map((pct) => (
                      <option key={pct} value={pct}>
                        Diskon {pct}%
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {!admin && proposeOpen && (
        <FormModal
          title="Ajukan produk Flash Sale"
          onClose={() => setProposeOpen(false)}
        >
          <form className="account-form" onSubmit={submit}>
            <label>
              Produk
              <select
                required
                name="product"
                value={selection}
                onChange={(event) => {
                  setSelection(event.target.value);
                  setVariantId("");
                  setPromoPrice("");
                  setPromoQuota("");
                }}
              >
                <option value="">Pilih produk</option>
                {products
                  .filter(({ active, stock }) => active && stock > 0)
                  .map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name} ({formatMoney(product.price)})
                    </option>
                  ))}
              </select>
            </label>
            {item?.variants?.length > 0 && (
              <label>
                Variasi
                <select
                  key={item.id}
                  name="variant"
                  required
                  value={variantId}
                  onChange={(event) => {
                    setVariantId(event.target.value);
                    setPromoPrice("");
                    setPromoQuota("");
                  }}
                >
                  <option value="">Pilih variasi</option>
                  {item.variants
                    .filter(({ stock }) => stock > 0)
                    .map((variant) => (
                      <option key={variant.id} value={variant.id}>
                        {variant.options.join(" / ")} · {formatMoney(variant.price)} · stok {variant.stock}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <label>
              Harga promo (Rp)
              <input
                name="price"
                type="number"
                min="1"
                max={regularPrice > 1 ? regularPrice - 1 : undefined}
                required
                value={promoPrice}
                onChange={(event) => setPromoPrice(event.target.value)}
              />
              {regularPrice > 0 && (
                <small className="commerce-muted">
                  Harga normal {formatMoney(regularPrice)}
                  {discountPct > 0 ? ` · Hemat ${discountPct}%` : ""}
                </small>
              )}
            </label>
            <label>
              Kuota promo
              <input
                name="quota"
                type="number"
                min="1"
                max={maxQuota || undefined}
                required
                value={promoQuota}
                onChange={(event) => setPromoQuota(event.target.value)}
              />
              {maxQuota > 0 && (
                <small className="commerce-muted">
                  Maksimal {maxQuota} unit sesuai stok saat ini
                </small>
              )}
            </label>
            <div className="commerce-actions">
              <button className="button button-primary" disabled={busy}>
                Ajukan Flash Sale
              </button>
              <button
                type="button"
                className="button button-outline"
                onClick={() => setProposeOpen(false)}
              >
                Batal
              </button>
            </div>
          </form>
        </FormModal>
      )}
      {admin && rows?.length > 0 && (
        <div className="commerce-tabs" role="tablist" aria-label="Filter status Flash Sale">
          {[
            ["all", "Semua"],
            ["requested", "Ditinjau"],
            ["approved", "Disetujui"],
            ["rejected", "Ditolak"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={statusFilter === key}
              className="commerce-tab"
              data-active={statusFilter === key}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <p className="commerce-message" role="status">
        {message}
      </p>
      {visibleRows.map((row) => {
        const reg = Number(row.regular_price || 0);
        const pct =
          reg > row.price ? Math.round(((reg - row.price) / reg) * 100) : 0;
        return (
          <article key={row.id} className="commerce-record">
            <div>
              <strong>
                {row.name}
                {row.options?.length ? ` · ${row.options.join(" / ")}` : ""}
              </strong>
              <p>
                {row.shop} · {formatMoney(row.price)}
                {reg > 0 ? ` (normal ${formatMoney(reg)}${pct ? `, -${pct}%` : ""})` : ""}{" "}
                · {row.reserved} / {row.quota} unit
                {typeof row.current_stock === "number"
                  ? ` · stok kini ${row.current_stock}`
                  : ""}
              </p>
              <small>
                {
                  {
                    requested: "Ditinjau",
                    approved: "Disetujui",
                    rejected: "Ditolak",
                  }[row.status]
                }
                {row.starts_at && row.ends_at
                  ? ` · ${new Date(row.starts_at).toLocaleString("id-ID")} sampai ${new Date(row.ends_at).toLocaleString("id-ID")}`
                  : ""}
              </small>
            </div>
            {!admin && row.status === "requested" && (
              <div className="commerce-actions">
                <button
                  type="button"
                  className="button button-outline button-sm"
                  disabled={busy}
                  onClick={() => cancelRequest(row.id)}
                >
                  Batalkan
                </button>
              </div>
            )}
            {admin && row.status === "approved" && (
              <div className="commerce-actions">
                <button
                  type="button"
                  className="button button-outline button-sm"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("Batalkan Flash Sale yang sedang disetujui ini?"))
                      decideRow(row.id, "rejected");
                  }}
                >
                  Batalkan promo
                </button>
              </div>
            )}
            {admin && row.status === "requested" && (
              <div className="commerce-actions">
                <button
                  type="button"
                  className="button button-primary button-sm"
                  disabled={busy}
                  onClick={() => setReviewRow(row)}
                >
                  Tinjau &amp; jadwalkan
                </button>
              </div>
            )}
          </article>
        );
      })}
      {admin && reviewRow && (
        <FormModal
          title={`Tinjau Flash Sale · ${reviewRow.name}`}
          onClose={() => setReviewRow(null)}
        >
          <p className="commerce-muted" style={{ marginTop: 0 }}>
            {reviewRow.shop} · Promo {formatMoney(reviewRow.price)} · Kuota{" "}
            {reviewRow.quota} unit
          </p>
          <form
            className="account-form"
            onSubmit={(event) => submit(event, reviewRow.id)}
          >
            <label>
              Mulai (waktu perangkat)
              <input name="startsAt" type="datetime-local" />
            </label>
            <label>
              Berakhir (waktu perangkat)
              <input name="endsAt" type="datetime-local" />
            </label>
            <div className="commerce-actions">
              <button
                className="button button-primary"
                value="approved"
                disabled={busy}
              >
                Setujui &amp; jadwalkan
              </button>
              <button
                className="button button-outline"
                value="rejected"
                disabled={busy}
              >
                Tolak
              </button>
            </div>
          </form>
        </FormModal>
      )}
      {rows === null ? (
        <p className="commerce-muted">Memuat daftar Flash Sale...</p>
      ) : (
        visibleRows.length === 0 && (
          <p className="commerce-muted">Belum ada pengajuan.</p>
        )
      )}
    </section>
  );
}

function axisText(data) {
  return data.axes.map((_axis, index) =>
    [...new Set(data.variants.map((row) => row.options[index]))].join(", "),
  );
}

function Preview({ data, photoUrl }) {
  const root = useRef(null);
  useEffect(() => {
    const variants = data.variants.filter(({ active }) => active !== false);
    renderProductView(
      root.current,
      {
        ...data,
        photoIds: data.photos,
        variants,
        price: variants.some(({ price }) => price)
          ? Math.min(...variants.map(({ price }) => price).filter(Boolean))
          : data.price,
      },
      { preview: true, photoUrl },
    );
  }, [data, photoUrl]);
  return <div ref={root} />;
}

export function ProductEditor({ editorId }) {
  const [record, setRecord] = useState(
    editorId === "new"
      ? { id: null, revision: 0, data: empty, published: false }
      : null,
  );
  const [data, setData] = useState(editorId === "new" ? empty : null);
  const [values, setValues] = useState([]);
  const [files, setFiles] = useState([]);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [bulk, setBulk] = useState({ price: "", stock: "", weight: "" });
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [categoryOptions, setCategoryOptions] = useState(fallbackCategories);
  const [tagsText, setTagsText] = useState("");
  const creation = useRef(crypto.randomUUID());
  useEffect(() => {
    api("/catalog/categories")
      .then(({ categories: list }) => {
        if (Array.isArray(list) && list.length)
          setCategoryOptions(list.map(({ name }) => name));
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const dataRef = useRef(data);
  dataRef.current = data;
  const recordRef = useRef(record);
  recordRef.current = record;
  const set = (key, value) => {
    setDirty(true);
    setData((current) => {
      const next = { ...current, [key]: value };
      dataRef.current = next;
      return next;
    });
  };

  useEffect(() => {
    if (editorId === "new") {
      creation.current = crypto.randomUUID();
      const freshRecord = { id: null, revision: 0, published: false };
      const freshData = { ...empty, tags: [], axes: [], variants: [], photos: [] };
      recordRef.current = freshRecord;
      dataRef.current = freshData;
      setRecord(freshRecord);
      setData(freshData);
      setTagsText("");
      setValues([]);
      setFiles([]);
      setPreview(false);
      setDirty(false);
      setMessage("");
      setLoadError(false);
      return;
    }
    if (String(recordRef.current?.id) === String(editorId) && dataRef.current)
      return;
    setLoadError(false);
    api("/store/drafts/" + editorId)
      .then((entry) => {
        recordRef.current = entry;
        dataRef.current = entry.data;
        setRecord(entry);
        setData(entry.data);
        setTagsText(Array.isArray(entry.data?.tags) ? entry.data.tags.join(", ") : "");
        setValues(axisText(entry.data));
        setDirty(false);
      })
      .catch((error) => {
        setMessage(error.message);
        setLoadError(true);
      });
  }, [editorId]);

  function validateNumericFields(draft) {
    const validInt = (value, min, max) =>
      value === null ||
      value === "" ||
      (Number.isSafeInteger(value) && value >= min && value <= max);
    if (
      !validInt(draft.price, 1, 100000000) ||
      !validInt(draft.stock, 0, 100000) ||
      !validInt(draft.weight, 1, 20000)
    )
      return "Periksa harga (Rp1–Rp100.000.000), stok (0–100.000), dan berat (1–20.000 gram) berupa bilangan bulat.";
    for (const row of draft.variants || []) {
      if (
        !validInt(row.price, 1, 100000000) ||
        !validInt(row.stock, 0, 100000) ||
        !validInt(row.weight, 1, 20000)
      )
        return "Periksa harga, stok, dan berat setiap variasi agar berupa bilangan bulat dalam rentang yang valid.";
    }
    return "";
  }

  async function ensureDraft() {
    if (recordRef.current?.id) return recordRef.current;
    const created = await api("/store/drafts", { key: creation.current });
    const entry = { ...recordRef.current, ...created };
    recordRef.current = entry;
    setRecord(entry);
    if (location.pathname === editorUrl + "new")
      navigate(editorUrl + created.id, { replace: true });
    return entry;
  }

  async function persist(changes, entry = null) {
    const invalid = validateNumericFields(changes);
    if (invalid) throw new Error(invalid);
    const current = entry || (await ensureDraft());
    const saved = await api("/store/drafts/" + current.id, {
      revision: current.revision,
      data: changes,
    });
    const nextRecord = { ...current, ...saved };
    recordRef.current = nextRecord;
    setRecord(nextRecord);
    setDirty(false);
    return saved;
  }

  async function work(operation) {
    setBusy(true);
    setMessage("");
    try {
      await operation();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function upload(pending) {
    if (!pending.length) return;
    await work(async () => {
      const current = await ensureDraft();
      const added = [];
      const failed = [];
      let totalCount = (dataRef.current?.photos || []).length;
      for (const entry of pending) {
        try {
          if (totalCount >= 8) throw new Error("Maksimal delapan foto.");
          if (entry.file.size > 3 * 1024 * 1024)
            throw new Error("Ukuran maksimal 3 MB.");
          const response = await fetch(
            `/api/store/drafts/${current.id}/photos`,
            {
              method: "PUT",
              headers: { "Content-Type": entry.file.type },
              body: entry.file,
              signal: AbortSignal.timeout(16000),
            },
          );
          const result = await response.json().catch(() => ({}));
          if (!response.ok || !result.id)
            throw new Error(result.error || "Foto gagal diunggah.");
          if (
            !(dataRef.current?.photos || []).includes(result.id) &&
            !added.includes(result.id)
          ) {
            added.push(result.id);
            totalCount += 1;
          }
        } catch (error) {
          failed.push({ ...entry, error: error.message });
        }
      }
      setFiles(failed);
      if (added.length) {
        const latest = dataRef.current;
        const photos = [
          ...latest.photos,
          ...added.filter((id) => !latest.photos.includes(id)),
        ].slice(0, 8);
        const changes = { ...latest, photos };
        dataRef.current = changes;
        setData(changes);
        await persist(changes, current);
      }
      setMessage(
        failed.length
          ? "Periksa foto yang belum berhasil diunggah."
          : "Foto disimpan ke draf.",
      );
    });
  }

  function generate() {
    const clean = (value) =>
      value
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
    const choices = values.map((value) => [
      ...new Map(
        clean(value).map((entry) => [entry.toLocaleLowerCase("id"), entry]),
      ).values(),
    ]);
    if (
      choices.length !== data.axes.length ||
      choices.some(
        (list) =>
          !list.length ||
          list.length > 8 ||
          list.some((part) => part.length > 35),
      )
    ) {
      setMessage("Isi 1 sampai 8 pilihan per jenis variasi, dipisahkan koma.");
      return;
    }
    const combinations = choices.reduce(
      (all, list) =>
        all.flatMap((entry) => list.map((option) => [...entry, option])),
      [[]],
    );
    const current = new Map(
      data.variants.map((row) => [JSON.stringify(row.options), row]),
    );
    set(
      "variants",
      combinations.map(
        (options) =>
          current.get(JSON.stringify(options)) || {
            id: crypto.randomUUID(),
            options,
            price: data.price,
            stock: data.stock,
            weight: data.weight,
            active: true,
            photoId: null,
          },
      ),
    );
    setMessage("");
  }

  function refreshStock() {
    if (!recordRef.current?.published) return;
    return work(async () => {
      const latestEntry = await api("/store/drafts/" + recordRef.current.id);
      const { live, revision } = latestEntry;
      const stock = new Map(live.variants.map((row) => [row.id, row.stock]));
      const nextRecord = { ...recordRef.current, revision };
      recordRef.current = nextRecord;
      setRecord(nextRecord);
      setData((current) => {
        const next = {
          ...current,
          baseVersion: live.baseVersion,
          stock: live.stock,
          variants: current.variants.map((row) => ({
            ...row,
            stock: stock.get(row.id) ?? row.stock,
          })),
        };
        dataRef.current = next;
        return next;
      });
      setMessage("Stok terbaru dimuat. Periksa sebelum menerbitkan.");
    });
  }

  const photoUrl = (photo, width) =>
    photo && record?.id
      ? `/api/store/drafts/${record.id}/photos/${photo}?w=${width}`
      : "";
  const number = (input) => (input.value === "" ? null : Number(input.value));
  const setVariant = (id, key, value) =>
    set(
      "variants",
      data.variants.map((row) =>
        row.id === id ? { ...row, [key]: value } : row,
      ),
    );
  if (!data)
    return (
      <section className="account-card commerce-panel">
        <p role="status">
          {loadError ? message : "Editor produk sedang dimuat."}
        </p>
      </section>
    );

  return (
    <div className="seller-editor">
      <div className="commerce-heading">
        <h2>
          {preview
            ? "Pratinjau produk"
            : record.published
              ? "Edit produk"
              : "Tambah produk"}
        </h2>
        {record.published && (
          <a className="text-action" href={`/product/${record.id}`}>
            Lihat versi tayang
          </a>
        )}
      </div>
      {!preview && (
        <>
          <section className="account-card commerce-panel">
            <h3>Informasi produk</h3>
            <div className="commerce-form">
              <label>
                Nama produk
                <input
                  maxLength="100"
                  value={data.name}
                  onChange={(event) => set("name", event.target.value)}
                />
              </label>
              <label>
                Kategori utama
                <select
                  value={data.category}
                  onChange={(event) => set("category", event.target.value)}
                >
                  <option value="">Pilih kategori utama</option>
                  {categoryOptions.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                  {data.category && !categoryOptions.includes(data.category) && (
                    <option value={data.category}>{data.category}</option>
                  )}
                </select>
                <small className="commerce-muted">
                  Kategori utama terkurasi agar katalog rapi dan mudah ditemukan.
                </small>
              </label>
              <label>
                Tag produk (opsional, maks. 3)
                <input
                  maxLength="80"
                  placeholder="Contoh: gaming, ringan, waterproof"
                  value={tagsText}
                  onChange={(event) => {
                    const nextText = event.target.value;
                    setTagsText(nextText);
                    const parsed = nextText
                      .split(",")
                      .map((part) => part.replace(/^#+/, "").trim().slice(0, 24))
                      .filter(Boolean)
                      .slice(0, 3);
                    set("tags", parsed);
                  }}
                />
                <small className="commerce-muted">
                  Pisahkan dengan koma agar produk muncul di pencarian kata kunci.
                </small>
              </label>
              <label className="commerce-wide">
                Deskripsi
                <textarea
                  maxLength="500"
                  rows="4"
                  value={data.description}
                  onChange={(event) => set("description", event.target.value)}
                />
              </label>
            </div>
          </section>
          <section className="account-card commerce-panel">
            <div className="commerce-heading">
              <h3>Foto produk</h3>
              <span className="commerce-muted">
                {data.photos.length} dari 8 foto
              </span>
            </div>
            <div className="editor-photos">
              {data.photos.map((photo, index) => (
                <div className="editor-photo" key={photo}>
                  <img
                    src={photoUrl(photo, 160)}
                    alt={`Foto ${index + 1}`}
                    width="144"
                    height="144"
                  />
                  <div className="editor-photo-actions">
                    {index === 0 ? (
                      <strong>Foto utama</strong>
                    ) : (
                      <button
                        className="text-action"
                        type="button"
                        aria-label={`Jadikan foto ${index + 1} utama`}
                        onClick={() =>
                          set("photos", [
                            photo,
                            ...data.photos.filter((id) => id !== photo),
                          ])
                        }
                      >
                        Jadikan utama
                      </button>
                    )}
                    {index > 0 && (
                      <button
                        className="text-action"
                        type="button"
                        aria-label={`Geser kiri foto ${index + 1}`}
                        onClick={() => {
                          const order = [...data.photos];
                          [order[index - 1], order[index]] = [
                            order[index],
                            order[index - 1],
                          ];
                          set("photos", order);
                        }}
                      >
                        ←
                      </button>
                    )}
                    {index < data.photos.length - 1 && (
                      <button
                        className="text-action"
                        type="button"
                        aria-label={`Geser kanan foto ${index + 1}`}
                        onClick={() => {
                          const order = [...data.photos];
                          [order[index], order[index + 1]] = [
                            order[index + 1],
                            order[index],
                          ];
                          set("photos", order);
                        }}
                      >
                        →
                      </button>
                    )}
                    <button
                      className="text-action"
                      type="button"
                      aria-label={`Hapus foto ${index + 1}`}
                      onClick={() =>
                        setData({
                          ...data,
                          photos: data.photos.filter((id) => id !== photo),
                          variants: data.variants.map((row) =>
                            row.photoId === photo
                              ? { ...row, photoId: null }
                              : row,
                          ),
                        })
                      }
                    >
                      Hapus
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {data.photos.length === 0 ? (
              <label
                className="upload-dropzone editor-upload"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  if (busy || data.photos.length >= 8) return;
                  const pending = Array.from(event.dataTransfer.files || [])
                    .slice(0, 8 - data.photos.length)
                    .map((file) => ({ file, id: crypto.randomUUID() }));
                  if (pending.length) upload([...files, ...pending]);
                }}
              >
                <span className="upload-dropzone-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="17 8 12 3 7 8" />
                    <line x1="12" y1="3" x2="12" y2="15" />
                  </svg>
                </span>
                <strong>Pilih atau seret foto produk ke sini</strong>
                <small>JPG, PNG, atau WebP · maks. 3 MB per foto (maks. 8 foto)</small>
                <input
                  className="sr-only"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  disabled={busy || data.photos.length >= 8}
                  onChange={(event) => {
                    const pending = Array.from(event.target.files)
                      .slice(0, 8)
                      .map((file) => ({ file, id: crypto.randomUUID() }));
                    event.target.value = "";
                    upload([...files, ...pending]);
                  }}
                />
              </label>
            ) : data.photos.length < 8 ? (
              <div className="commerce-actions">
                <label className="button button-outline button-sm">
                  + Tambah foto ({data.photos.length}/8)
                  <input
                    className="sr-only"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    disabled={busy}
                    onChange={(event) => {
                      const pending = Array.from(event.target.files)
                        .slice(0, 8 - data.photos.length)
                        .map((file) => ({ file, id: crypto.randomUUID() }));
                      event.target.value = "";
                      upload([...files, ...pending]);
                    }}
                  />
                </label>
              </div>
            ) : null}
            {files.map((entry) => (
              <div className="commerce-record" key={entry.id}>
                <span>
                  {entry.file.name} · {entry.error}
                </span>
                <div className="commerce-actions">
                  <button
                    className="text-action"
                    disabled={busy}
                    type="button"
                    onClick={() => upload(files)}
                  >
                    Coba lagi
                  </button>
                  <button
                    className="text-action"
                    disabled={busy}
                    type="button"
                    onClick={() =>
                      setFiles(files.filter(({ id }) => id !== entry.id))
                    }
                  >
                    Hapus
                  </button>
                </div>
              </div>
            ))}
          </section>
          <section className="account-card commerce-panel">
            <div className="commerce-heading">
              <h3>Harga, stok, dan variasi</h3>
              {record.published && (
                <button
                  className="text-action"
                  type="button"
                  disabled={busy}
                  onClick={refreshStock}
                >
                  Ambil stok terbaru
                </button>
              )}
            </div>
            <div className="commerce-form commerce-stock-fields">
              {[
                ["price", "Harga (Rp)", 1, 100000000],
                ["stock", "Stok", 0, 100000],
                ["weight", "Berat (gram)", 1, 20000],
              ].map(([key, label, min, max]) => (
                <label key={key}>
                  {data.axes.length ? `${label} awal variasi` : label}
                  <input
                    type="number"
                    step="1"
                    min={min}
                    max={max}
                    value={data[key] ?? ""}
                    onChange={(event) => set(key, number(event.target))}
                  />
                </label>
              ))}
            </div>
            {data.axes.map((axis, index) => (
              <div className="commerce-form variant-axis" key={index}>
                <label>
                  Jenis variasi {index + 1}
                  <input
                    maxLength="24"
                    value={axis}
                    placeholder={index ? "Ukuran" : "Warna"}
                    onChange={(event) =>
                      set(
                        "axes",
                        data.axes.map((entry, at) =>
                          at === index ? event.target.value : entry,
                        ),
                      )
                    }
                  />
                </label>
                <label>
                  Pilihan, dipisahkan koma
                  <input
                    maxLength="290"
                    value={values[index] || ""}
                    placeholder={index ? "M, L, XL" : "Hitam, Putih"}
                    onChange={(event) =>
                      setValues(
                        values.map((entry, at) =>
                          at === index ? event.target.value : entry,
                        ),
                      )
                    }
                  />
                </label>
                <button
                  className="text-action"
                  type="button"
                  onClick={() => {
                    setData({
                      ...data,
                      axes: data.axes.filter((_entry, at) => at !== index),
                      variants: [],
                    });
                    setValues(values.filter((_entry, at) => at !== index));
                  }}
                >
                  Hapus jenis
                </button>
              </div>
            ))}
            <div className="commerce-actions">
              {data.axes.length < 2 && (
                <button
                  className="button button-outline"
                  type="button"
                  onClick={() => {
                    setData({
                      ...data,
                      axes: [...data.axes, ""],
                      variants: [],
                    });
                    setValues([...values, ""]);
                  }}
                >
                  Tambah jenis variasi
                </button>
              )}
              {data.axes.length > 0 && (
                <button
                  className="button button-outline"
                  type="button"
                  onClick={generate}
                >
                  Buat kombinasi
                </button>
              )}
            </div>
            {data.variants.length > 0 && (
              <div className="variant-list">
                <div className="variant-bulk">
                  <strong>Atur massal</strong>
                  <input
                    type="number"
                    min="1"
                    max="100000000"
                    placeholder="Harga (Rp)"
                    value={bulk.price}
                    onChange={(event) =>
                      setBulk({ ...bulk, price: event.target.value })
                    }
                  />
                  <input
                    type="number"
                    min="0"
                    max="100000"
                    placeholder="Stok"
                    value={bulk.stock}
                    onChange={(event) =>
                      setBulk({ ...bulk, stock: event.target.value })
                    }
                  />
                  <input
                    type="number"
                    min="1"
                    max="20000"
                    placeholder="Berat (g)"
                    value={bulk.weight}
                    onChange={(event) =>
                      setBulk({ ...bulk, weight: event.target.value })
                    }
                  />
                  <button
                    type="button"
                    className="button button-outline button-sm"
                    onClick={() => {
                      const next = data.variants.map((row) => ({
                        ...row,
                        price:
                          bulk.price !== ""
                            ? Math.trunc(Number(bulk.price))
                            : row.price,
                        stock:
                          bulk.stock !== ""
                            ? Math.trunc(Number(bulk.stock))
                            : row.stock,
                        weight:
                          bulk.weight !== ""
                            ? Math.trunc(Number(bulk.weight))
                            : row.weight,
                      }));
                      set("variants", next);
                    }}
                  >
                    Terapkan ke semua
                  </button>
                </div>
                {data.variants.map((row) => (
                  <div key={row.id} className="variant-row">
                    <strong>{row.options.join(" / ")}</strong>
                    {[
                      ["price", "Harga (Rp)", 1, 100000000],
                      ["stock", "Stok", 0, 100000],
                      ["weight", "Berat (g)", 1, 20000],
                    ].map(([key, label, min, max]) => (
                      <label key={key}>
                        {label}
                        <input
                          type="number"
                          min={min}
                          max={max}
                          value={row[key] ?? ""}
                          onChange={(event) => {
                            setDirty(true);
                            setVariant(row.id, key, number(event.target));
                          }}
                        />
                      </label>
                    ))}
                    <label>
                      Foto
                      <div className="variant-photo-pick">
                        {row.photoId && (
                          <img
                            src={photoUrl(row.photoId, 160)}
                            alt=""
                            width="32"
                            height="32"
                          />
                        )}
                        <select
                          value={row.photoId || ""}
                          onChange={(event) => {
                            setDirty(true);
                            setVariant(
                              row.id,
                              "photoId",
                              event.target.value || null,
                            );
                          }}
                        >
                          <option value="">Foto utama</option>
                          {data.photos.map((id, index) => (
                            <option key={id} value={id}>
                              Foto {index + 1}
                            </option>
                          ))}
                        </select>
                      </div>
                    </label>
                    <label className="check-field">
                      <input
                        type="checkbox"
                        checked={row.active !== false}
                        onChange={(event) =>
                          setVariant(row.id, "active", event.target.checked)
                        }
                      />{" "}
                      Dijual
                    </label>
                  </div>
                ))}
              </div>
            )}
          </section>
          <section className="account-card commerce-panel">
            <label className="check-field">
              <input
                type="checkbox"
                checked={data.affiliateEnabled}
                onChange={(event) =>
                  set("affiliateEnabled", event.target.checked)
                }
              />{" "}
              Aktifkan affiliate dengan komisi 3% dari penjualan yang selesai
            </label>
            <label className="check-field">
              <input
                type="checkbox"
                checked={data.active}
                onChange={(event) => set("active", event.target.checked)}
              />{" "}
              Tampilkan di katalog setelah terbit
            </label>
          </section>
        </>
      )}
      {preview && (
        <section className="account-card commerce-panel seller-preview">
          <Preview data={data} photoUrl={photoUrl} />
        </section>
      )}
      <div className="account-card editor-bar">
        <p className="commerce-message" role="status">
          {message}
        </p>
        <div className="commerce-actions">
          {preview ? (
            <>
              <button
                className="button button-outline"
                type="button"
                disabled={busy}
                onClick={() => setPreview(false)}
              >
                Kembali edit
              </button>
              <button
                className="button button-primary"
                type="button"
                disabled={busy}
                onClick={() =>
                  work(async () => {
                    const saved = await persist(data);
                    await api(`/store/drafts/${saved.id}/publish`, {
                      revision: saved.revision,
                    });
                    setDirty(false);
                    navigate(productListUrl);
                  })
                }
              >
                {record.published ? "Terbitkan perubahan" : "Terbitkan produk"}
              </button>
            </>
          ) : (
            <>
              {record.id && (!record.published || record.has_draft) && (
                <button
                  className="button button-outline"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const label = record.published
                      ? "Buang perubahan draf dan kembali ke versi tayang?"
                      : "Hapus draf produk ini secara permanen?";
                    if (!window.confirm(label)) return;
                    work(async () => {
                      await api(`/store/drafts/${record.id}`, {
                        method: "DELETE",
                      });
                      setDirty(false);
                      navigate(productListUrl);
                    });
                  }}
                >
                  {record.published ? "Buang draf" : "Hapus draf"}
                </button>
              )}
              <button
                className="button button-outline"
                type="button"
                disabled={busy}
                onClick={() =>
                  work(async () => {
                    await persist(data);
                    setMessage("Draf disimpan.");
                  })
                }
              >
                Simpan draf
              </button>
              <button
                className="button button-outline"
                type="button"
                disabled={busy}
                onClick={() => {
                  const invalid = validateNumericFields(dataRef.current);
                  if (invalid) {
                    setMessage(invalid);
                    return;
                  }
                  setMessage("");
                  setPreview(true);
                  window.scrollTo(0, 0);
                }}
              >
                Pratinjau
              </button>
              <button
                className="button button-primary"
                type="button"
                disabled={busy}
                onClick={() =>
                  work(async () => {
                    const saved = await persist(data);
                    await api(`/store/drafts/${saved.id}/publish`, {
                      revision: saved.revision,
                    });
                    setDirty(false);
                    navigate(productListUrl);
                  })
                }
              >
                {record.published ? "Terbitkan perubahan" : "Terbitkan"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
