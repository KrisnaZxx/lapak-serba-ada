import { api } from "./client-api.js";
import { currentPath, navigate } from "./router.js";
import {
  catalogPhoto,
  renderProductView,
  selectedItem,
} from "./product-view.js";

const CHUNK_RELOAD_KEY = "lsa-chunk-reload-at";
function recoverStaleChunk() {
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
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  recoverStaleChunk();
});

let secondaryCssPromise = null;
function loadSecondaryCss() {
  secondaryCssPromise ||= import("./secondary.css").catch(() => {
    secondaryCssPromise = null;
  });
  return secondaryCssPromise;
}
if (currentPath() !== "/") loadSecondaryCss();

let accountModule = null;
let accountModulePromise = null;
function loadAccountModule() {
  loadSecondaryCss();
  if (accountModule) return Promise.resolve(accountModule);
  accountModulePromise ||= import("./account.jsx")
    .then((mod) => {
      accountModule = mod;
      return mod;
    })
    .catch((error) => {
      accountModulePromise = null;
      if (
        /dynamically imported module|Importing a module script failed|Failed to fetch|ChunkLoadError|Unable to preload CSS/i.test(
          String(error?.message || error || ""),
        )
      ) {
        recoverStaleChunk();
      }
      throw error;
    });
  return accountModulePromise;
}

const encode = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const decodePart = (value) => {
  try {
    return decodeURIComponent(value || "");
  } catch {
    return "";
  }
};

function legacyPath(hash) {
  const [route, param, anchor] = hash.split("/");
  if (route === "home") return "/";
  if (route === "produk") {
    if (!param) return "/products";
    return "/product/" + param + (anchor === "ulasan" ? "#ulasan" : "");
  }
  if (route === "kategori") return "/products";
  if (route === "cari") return "/search" + (param ? "?q=" + param : "");
  if (route === "toko") return "/store/" + (param || "");
  if (route === "wishlist") return "/wishlist";
  if (route === "checkout") return "/checkout";
  if (route === "akun") {
    if (param === "checkout") return "/users/login?next=/checkout";
    const modes = {
      daftar: "register",
      pulihkan: "recover",
      "pulihkan-wa": "recover-wa",
      profil: "profile",
      alamat: "addresses",
      pesanan: "orders",
      notifikasi: "notifications",
      toko: "store",
      bantuan: "help",
      admin: "admin",
    };
    return "/users" + (modes[param] ? "/" + modes[param] : "");
  }
  return "";
}

const legacy = legacyPath(location.hash.slice(1));
if (legacy) history.replaceState(null, "", legacy);
const products = [];
function rememberProducts(items) {
  for (const item of items) {
    const product = { ...item };
    for (const field of ["name", "shop", "description", "rating", "image"])
      product[field] = encode(product[field]);
    const index = products.findIndex(({ id }) => id === product.id);
    if (index < 0) products.push(product);
    else products[index] = { ...products[index], ...product };
  }
}

let catalogCategories = [
  { name: "Pakaian", count: 0 },
  { name: "Tas & Aksesori", count: 0 },
  { name: "Elektronik", count: 0 },
  { name: "Handphone & Tablet", count: 0 },
  { name: "Sepatu", count: 0 },
  { name: "Perawatan & Kecantikan", count: 0 },
  { name: "Rumah Tangga", count: 0 },
  { name: "Makanan & Minuman", count: 0 },
];
let categoryFilterQuery = "";

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});
const money = (value) => rupiah.format(value);
const get = (selector) => document.querySelector(selector);
const icon = (name) =>
  `<span class="icon icon-${name === "heart-filled" ? "heart" : name}${name === "star" ? " star" : ""}" aria-hidden="true"></span>`;
const findProduct = (id) =>
  products.find((product) => product.id === Number(id));
const cartKey = "lapakserbada-cart";
const wishlistKey = "lapakserbada-wishlist";
const checkoutKey = "lapakserbada-checkout";
const paymentKey = "lapakserbada-payment";
const lineKey = (id, variantId) =>
  variantId ? `${id}:${variantId}` : String(id);
const validLine =
  /^([1-9]\d{0,9})(?::([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}))?$/i;
function cartProduct(key) {
  const [, id, variantId] = validLine.exec(key) || [];
  const product = findProduct(id);
  if (!product) return null;
  return { ...product, ...selectedItem(product, variantId || null), key };
}

function storedEntries(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

const cart = new Map();
for (const entry of storedEntries(cartKey)) {
  if (!Array.isArray(entry)) continue;
  const key = String(entry[0]).toLowerCase();
  const quantity = Number(entry[1]?.quantity ?? entry[1]);
  if (validLine.test(key) && Number.isSafeInteger(quantity) && quantity > 0) {
    cart.set(key, Math.min(quantity, 50));
  }
}
const wishlist = new Set(
  storedEntries(wishlistKey)
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0 && id <= 2147483647),
);
const cachedIds = [
  ...new Set(
    [
      ...[...cart.keys()].map((key) => Number(validLine.exec(key)?.[1])),
      ...wishlist,
      Number(/^\/product\/(\d+)/.exec(location.pathname)?.[1]),
      ...readCheckoutDraft().items.map(({ id }) => Number(id)),
    ].filter((id) => Number.isInteger(id) && id > 0 && id <= 2147483647),
  ),
];
let currentSessionUser = null;
let cartRefreshInFlight = false;
async function hydrateIds(ids, force = false) {
  const unique = [
    ...new Set(
      ids
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0 && id <= 2147483647),
    ),
  ];
  if (!unique.length) return;
  const loadedIds = new Set();
  let failed = false;
  for (let start = 0; start < unique.length; start += 100) {
    const slice = unique.slice(start, start + 100);
    try {
      const { products: found } = await api(
        "/catalog?details=1&ids=" + slice.join(","),
      );
      rememberProducts(found);
      for (const item of found) loadedIds.add(item.id);
    } catch {
      failed = true;
    }
  }
  if (!failed && !force) {
    let cartChanged = false;
    let wishChanged = false;
    for (const key of [...cart.keys()]) {
      const id = Number(validLine.exec(key)?.[1]);
      if (unique.includes(id) && !loadedIds.has(id)) {
        cart.delete(key);
        cartChanged = true;
      }
    }
    for (const id of [...wishlist]) {
      if (unique.includes(id) && !loadedIds.has(id)) {
        wishlist.delete(id);
        wishChanged = true;
      }
    }
    if (cartChanged) localStorage.setItem(cartKey, JSON.stringify([...cart]));
    if (wishChanged)
      localStorage.setItem(wishlistKey, JSON.stringify([...wishlist]));
  }
  renderWishlist();
  renderCart();
}

let hydrationPromise = Promise.resolve();
if (cachedIds.length) {
  hydrationPromise = hydrateIds(cachedIds).then(() => {
    if (
      ["/checkout", "/cart", "/wishlist"].includes(currentPath()) ||
      currentPath().startsWith("/product/")
    ) {
      renderRoute();
    }
  });
}
const homeSeed = sessionStorage.getItem("lsa-home-seed") || crypto.randomUUID();
sessionStorage.setItem("lsa-home-seed", homeSeed);
let activeCategory = "Semua";
let query = "";
let searchType = "products";
let searchFilters = {
  category: "",
  minPrice: "",
  maxPrice: "",
  location: "",
  rating: "",
  inStock: "",
};
let storeSearchRequest = 0;
let toastTimer;

function productImage(product, lazy = true, width = 200) {
  const src = catalogPhoto(product.id, product.photoId, width);
  const srcset =
    width <= 320
      ? ` srcset="${catalogPhoto(product.id, product.photoId, 200)} 200w, ${catalogPhoto(product.id, product.photoId, 320)} 320w, ${catalogPhoto(product.id, product.photoId, 400)} 400w" sizes="(max-width: 760px) 46vw, 196px"`
      : "";
  return `<img src="${src}"${srcset} alt="${product.name}" ${lazy ? 'loading="lazy"' : ""} decoding="async" width="${width}" height="${width}">`;
}

function priceMarkup(product) {
  const displayPrice = product.flashPrice ?? product.price;
  const comparePrice = product.flashPrice
    ? product.flashOldPrice || product.price
    : !product.axes?.length
      ? product.oldPrice
      : null;
  if (!comparePrice || comparePrice <= displayPrice)
    return `<strong>${product.axes?.length && !product.flashPrice ? "Mulai " : ""}${money(displayPrice)}</strong>`;
  const discount = Math.round((1 - displayPrice / comparePrice) * 100);
  return `<strong>${money(displayPrice)}</strong><span class="price-original"><span class="discount">-${discount}%</span><del>${money(comparePrice)}</del></span>`;
}

function wishlistButton(product, label = false) {
  const saved = wishlist.has(product.id);
  const text = saved ? "Tersimpan" : "Simpan";
  return `<button class="${label ? "button button-outline" : "save-button"}" type="button" data-save="${product.id}" aria-pressed="${saved}" aria-label="${text} ${product.name} ke wishlist">${icon(saved ? "heart-filled" : "heart")}${label ? `<span>${text}</span>` : ""}</button>`;
}

function productMarkup(product, eager = false, { hideShop = false } = {}) {
  const outOfStock = Number(product.stock) <= 0;
  return `<article class="product-card${outOfStock ? " is-sold-out" : ""}">
    <a class="product-link" href="/product/${product.id}">
      <div class="product-visual">
        ${productImage(product, !eager)}
        ${product.flashPrice ? '<span class="card-badge card-badge-flash">Flash Sale</span>' : ""}
        ${outOfStock ? '<span class="card-badge card-badge-empty">Stok habis</span>' : ""}
      </div>
      <div class="product-info">
        <h3>${product.name}</h3>
        <div class="price">${priceMarkup(product)}</div>
        <div class="product-meta">${icon("star")} <span>${product.rating} · ${product.sold} terjual</span></div>
        ${hideShop ? "" : `<div class="product-shop">${icon("shop")} <span>${product.shop}${product.city ? ` · ${encode(product.city)}` : ""}</span></div>`}
      </div>
    </a>
    ${wishlistButton(product)}
    ${!outOfStock ? `<button class="quick-add" type="button" data-add="${product.id}" aria-label="${product.axes?.length ? "Pilih variasi" : "Tambah"} ${product.name}">${icon("plus")}</button>` : ""}
  </article>`;
}

function productSkeletonMarkup(count = 8, label = "Produk sedang dimuat") {
  return `${Array.from(
    { length: count },
    () => `<article class="product-card product-card-skeleton" aria-hidden="true">
    <div class="product-visual"><span class="skeleton-block skeleton-image"></span></div>
    <div class="product-info"><span class="skeleton-block skeleton-line wide"></span><span class="skeleton-block skeleton-line medium"></span>
      <span class="skeleton-block skeleton-line short"></span><span class="skeleton-block skeleton-line medium"></span></div>
  </article>`,
  ).join("")}<span class="sr-only" role="status">${label}</span>`;
}

const pages = new Map();
async function loadProductPage(grid, button, params, append = false) {
  const previous = pages.get(grid);
  if (append && (!previous || previous.busy || !previous.hasMore)) return;
  const home = params.home;
  const state = append
    ? previous
    : { offset: 0, busy: false, hasMore: false, ids: new Set(), home };
  pages.set(grid, state);
  state.busy = true;
  grid.setAttribute("aria-busy", "true");
  button.disabled = true;
  button.classList.add("is-loading");
  button.innerHTML =
    '<span class="loading-spinner" aria-hidden="true"></span><span class="sr-only">Memuat produk berikutnya</span>';
  if (!append) {
    button.hidden = true;
    grid.innerHTML = productSkeletonMarkup();
  }
  try {
    const queryString = new URLSearchParams(
      home
        ? {
            ...home,
            category: params.category,
            ...state.cursor,
          }
        : { ...params, offset: String(state.offset) },
    );
    const result = await api(
      "/catalog" + (home ? "/home?" : "?") + queryString,
    );
    if (pages.get(grid) !== state) return;
    rememberProducts(result.products);
    state.offset += result.products.length;
    state.cursor = result.cursor;
    const hideShop = grid.id === "store-grid";
    const cards = result.products
      .filter(({ id }) => !state.ids.has(id))
      .map(({ id }, index) => {
        state.ids.add(id);
        return productMarkup(findProduct(id), !home && !append && index < 3, { hideShop });
      })
      .join("");
    await new Promise((r) => setTimeout(r, 0));
    if (pages.get(grid) !== state) return;
    if (append) grid.insertAdjacentHTML("beforeend", cards);
    else
      grid.innerHTML =
        cards ||
        '<div class="empty-state"><p>Belum ada produk yang cocok.</p><button type="button" class="button button-outline" data-reset>Reset filter</button></div>';
    state.hasMore = result.hasMore;
    button.hidden = !state.hasMore;
  } catch {
    if (pages.get(grid) !== state) return;
    if (append) showToast("Produk berikutnya belum dapat dimuat.");
    else {
      grid.innerHTML = '<p class="empty-state">Katalog belum dapat dimuat.</p>';
      button.hidden = false;
      state.hasMore = true;
    }
  } finally {
    if (pages.get(grid) === state) {
      state.busy = false;
      grid.removeAttribute("aria-busy");
      button.disabled = false;
      button.classList.remove("is-loading");
      button.textContent = "Muat lebih banyak";
    }
  }
}

async function loadStoreSearch(search) {
  const request = ++storeSearchRequest;
  const grid = get("#store-results-grid");
  const count = get("#store-search-count");
  count.textContent = "";
  grid.setAttribute("aria-busy", "true");
  grid.innerHTML =
    Array.from(
      { length: 4 },
      () => `<article class="store-result-card" aria-hidden="true">
    <span class="skeleton-block skeleton-line medium"></span><span class="skeleton-block skeleton-line wide"></span>
    <span class="skeleton-block skeleton-button"></span></article>`,
    ).join("") +
    '<span class="sr-only" role="status">Toko sedang dicari</span>';
  try {
    const { stores } = await api(
      "/catalog/stores?" +
        new URLSearchParams({
          q: search,
          sort: get("#store-sort-select").value,
          location: searchFilters.location,
          rating: searchFilters.rating,
        }),
    );
    if (request !== storeSearchRequest || currentPath() !== "/search") return;
    count.textContent = stores.length
      ? `${stores.length} toko ditampilkan`
      : "Tidak ada toko yang cocok.";
    grid.innerHTML = stores
      .map((store) => {
        const initial = encode(String(store.name || "T").trim().charAt(0).toUpperCase());
        const avatarHtml = store.avatar_id
          ? `<img class="store-result-avatar-img" src="/cdn/img/s/${encodeURIComponent(store.avatar_id)}.webp" alt="" width="42" height="42" loading="lazy" />`
          : `<span class="store-result-avatar" aria-hidden="true">${initial}</span>`;
        return `<article class="store-result-card">
      <div class="store-result-head">
        ${avatarHtml}
        <div>
          <h2>${encode(store.name)}</h2>
          <p class="store-result-meta">${store.product_count} produk${store.city ? " · " + encode(store.city) : ""}${store.rating ? ` · <span class="rating-star" aria-hidden="true">★</span> ${encode(String(store.rating))}` : ""}</p>
        </div>
      </div>
      ${store.description ? `<p class="store-result-desc">${encode(store.description)}</p>` : ""}
      <a class="button button-outline" href="/store/${encodeURIComponent(store.name)}">Lihat toko</a>
    </article>`;
      })
      .join("");
  } catch {
    if (request !== storeSearchRequest || currentPath() !== "/search") return;
    count.textContent = "";
    grid.innerHTML = '<p class="empty-state">Toko belum dapat dimuat.</p>';
  } finally {
    if (request === storeSearchRequest) grid.removeAttribute("aria-busy");
  }
}

function renderCatalog(append = false) {
  const grid = get("#product-grid");
  const isImageMode =
    currentPath() === "/search" &&
    new URLSearchParams(location.search).get("image") === "1" &&
    lastImageSearch;
  if (isImageMode) {
    renderImageSearchBanner();
    get("#catalog-title").textContent = lastImageSearch.fallback
      ? "Pilihan produk"
      : "Produk serupa";
    const items = lastImageSearch.products || [];
    rememberProducts(items);
    pages.delete(grid);
    grid.innerHTML = items.length
      ? items.map((p, i) => productMarkup(p, i < 3)).join("")
      : '<div class="empty-state"><p>Tidak ada produk yang cocok dengan gambar ini.</p></div>';
    const countEl = get("#catalog-count");
    if (countEl) countEl.textContent = `${items.length} produk ditampilkan`;
    get("#load-more").hidden = true;
    return;
  }
  renderImageSearchBanner();
  const sort = get("#sort-select").value;
  const home = currentPath() === "/" && sort === "featured";
  const currentPage = pages.get(grid);
  const homeSnapshot = home
    ? (append && currentPage?.home) || { seed: homeSeed, cutoff: Date.now() }
    : undefined;
  get("#catalog-title").textContent =
    currentPath() === "/search"
      ? "Hasil produk"
      : query
        ? "Hasil pencarian"
        : activeCategory === "Semua"
          ? currentPath() === "/products"
            ? "Semua produk"
            : "Rekomendasi untukmu"
          : activeCategory;
  document.querySelectorAll("[data-category]").forEach((button) => {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.category === activeCategory),
    );
  });
  return loadProductPage(
    grid,
    get("#load-more"),
    {
      q: query,
      category: activeCategory === "Semua" ? "" : activeCategory,
      sort,
      home: homeSnapshot,
      minPrice: searchFilters.minPrice || "",
      maxPrice: searchFilters.maxPrice || "",
      ...(currentPath() === "/search" || currentPath() === "/products"
        ? {
            location: searchFilters.location || "",
            rating: searchFilters.rating || "",
            inStock: searchFilters.inStock || "",
          }
        : {}),
    },
    append && pages.get(get("#product-grid"))?.offset > 0,
  );
}

let wishlistHydrating = false;
function renderWishlist() {
  const missing = [...wishlist].filter((id) => !findProduct(id));
  if (missing.length && !wishlistHydrating) {
    wishlistHydrating = true;
    hydrateIds(missing)
      .catch(() => {})
      .finally(() => {
        wishlistHydrating = false;
        renderWishlist();
      });
  }
  const saved = [...wishlist]
    .map((id) => findProduct(id))
    .filter(Boolean);
  const badge = get("#wishlist-count");
  if (badge) {
    badge.textContent = wishlist.size > 99 ? "99+" : wishlist.size;
    badge.hidden = wishlist.size === 0;
  }
  const summary = get("#wishlist-summary");
  if (summary) {
    summary.textContent = wishlist.size
      ? `${wishlist.size} produk tersimpan`
      : "Simpan produk favoritmu agar mudah ditemukan kembali.";
  }
  const clearBtn = get("#wishlist-clear-all");
  if (clearBtn) clearBtn.hidden = wishlist.size === 0;
  if (wishlist.size > 0 && !saved.length && wishlistHydrating) {
    get("#wishlist-grid").innerHTML =
      '<div class="empty-state"><p>Memuat produk wishlist...</p></div>';
    return;
  }
  get("#wishlist-grid").innerHTML = saved.length
    ? saved.map((product) => productMarkup(product)).join("")
    : '<div class="empty-state"><p>Belum ada produk tersimpan.</p><a class="button button-primary" href="/products">Jelajahi produk</a></div>';
}
get("#wishlist-clear-all")?.addEventListener("click", () => {
  if (!wishlist.size) return;
  wishlist.clear();
  localStorage.setItem(wishlistKey, "[]");
  renderWishlist();
  document
    .querySelectorAll("[data-wishlist]")
    .forEach((btn) => btn.setAttribute("aria-pressed", "false"));
  showToast("Wishlist dikosongkan.");
});

let flashRequest = 0;
let lastFlashSignature = "";
let flashCache = { at: 0, data: null };
async function renderFlash(full = false) {
  const request = ++flashRequest;
  const grid = get(full ? "#all-flash-grid" : "#home-flash-grid");
  const timerEl = get(full ? "#all-flash-timer" : "#home-flash-timer");
  try {
    const fresh =
      flashCache.data && Date.now() - flashCache.at < 15000
        ? flashCache.data
        : await api("/merchandising/flash-sale").then((data) => {
            flashCache = { at: Date.now(), data };
            return data;
          });
    const { offers, slot } = fresh;
    if (request !== flashRequest) return;
    await new Promise((r) => setTimeout(r, 0));
    if (request !== flashRequest) return;
    if (!full) get("#home-flash").hidden = !offers.length;
    const signature =
      (full ? "F:" : "H:") +
      offers
        .slice(0, full ? 48 : 6)
        .map((o) => `${o.id}:${o.remaining}:${o.price}`)
        .join(",");
    if (offers.length && timerEl) {
      const soonest = offers.reduce(
        (min, o) => (Date.parse(o.endsAt) < Date.parse(min) ? o.endsAt : min),
        offers[0].endsAt,
      );
      timerEl.hidden = false;
      timerEl.innerHTML = `${slot?.label ? `Sesi ${encode(slot.label)} · ` : ""}Berakhir dalam <time data-countdown="${encode(soonest)}" datetime="${encode(soonest)}"></time>`;
    } else if (timerEl) {
      timerEl.hidden = true;
    }
    if (signature === lastFlashSignature && grid.children.length > 0) {
      tickPromotions();
      return;
    }
    lastFlashSignature = signature;
    grid.innerHTML =
      offers
        .slice(0, full ? 48 : 6)
        .map((offer) => {
          const url =
            `/product/${offer.productId}` +
            (offer.variantId ? `?variant=${offer.variantId}` : "");
          const discountPct = Math.round(
            (1 - offer.price / offer.regularPrice) * 100,
          );
          const quota = Math.max(1, Number(offer.quota || offer.remaining));
          const pct = Math.min(
            100,
            Math.max(8, Math.round(((quota - offer.remaining) / quota) * 100)),
          );
          return `<article class="flash-card"><a href="${url}">
        <div class="flash-visual">
          <img src="${catalogPhoto(offer.productId, offer.photoId || null, 200)}" srcset="${catalogPhoto(offer.productId, offer.photoId || null, 200)} 200w, ${catalogPhoto(offer.productId, offer.photoId || null, 320)} 320w" sizes="(max-width: 760px) 44vw, 180px" width="200" height="200" alt="" loading="lazy" decoding="async">
          ${discountPct > 0 ? `<span class="card-badge card-badge-flash">-${discountPct}%</span>` : ""}
        </div>
        <div><h3>${encode(offer.name)}${offer.options?.length ? ` <small>${encode(offer.options.join(" / "))}</small>` : ""}</h3>
        <p class="price"><strong>${money(offer.price)}</strong> <del>${money(offer.regularPrice)}</del></p>
        <progress class="flash-quota-progress" value="${pct}" max="100" aria-label="Kuota terjual ${pct}%"></progress>
        <p class="flash-availability"><span>Sisa ${offer.remaining}</span><time data-countdown="${encode(offer.endsAt)}" datetime="${encode(offer.endsAt)}"></time></p></div>
      </a></article>`;
        })
        .join("") ||
      '<div class="empty-state"><p>Belum ada Flash Sale aktif saat ini.</p><a class="button button-primary" href="/products">Jelajahi katalog produk</a></div>';
    tickPromotions();
  } catch {
    if (full && request === flashRequest)
      grid.innerHTML =
        '<div class="empty-state"><p>Layanan Flash Sale belum dapat dimuat.</p><a class="button button-outline" href="/products">Lihat produk</a></div>';
  }
}

function tickPromotions() {
  const path = currentPath();
  const isProduct = path.startsWith("/product/");
  if (path !== "/" && path !== "/flash-sale" && !isProduct) return;
  const section = get(
    path === "/"
      ? "#home-flash"
      : path === "/flash-sale"
        ? "#flash-page"
        : "#product-page",
  );
  if (!section) return;
  let expired = false;
  section.querySelectorAll("[data-countdown]").forEach((timer) => {
    const total = Math.max(
      0,
      Math.ceil((Date.parse(timer.dataset.countdown) - Date.now()) / 1000),
    );
    const time = [
      Math.floor(total / 3600),
      Math.floor(total / 60) % 60,
      total % 60,
    ]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
    timer.textContent = total ? time : "Berakhir";
    if (!total && !timer.dataset.expired) {
      timer.dataset.expired = "true";
      expired = true;
    }
  });
  if (expired) {
    if (isProduct) {
      const id = Number(path.split("/")[2]);
      if (id) {
        api("/catalog/products/" + id)
          .then(({ product }) => {
            rememberProducts([product]);
            get("#product-page").dataset.productId = "";
            if (currentPath() === path) renderRoute();
          })
          .catch(() => {});
      }
    } else {
      lastFlashSignature = "";
      renderFlash(path === "/flash-sale");
    }
  }
}
setInterval(tickPromotions, 1000);
setInterval(() => {
  if (["/", "/flash-sale"].includes(currentPath()) && !document.hidden)
    renderFlash(currentPath() === "/flash-sale");
}, 30000);

function renderProduct(product, params) {
  const page = get("#product-page");
  const relatedMarkup = product.related?.length
    ? `<section class="related-products" aria-labelledby="related-title">
        <div class="section-heading">
          <h2 id="related-title">Produk lainnya dari ${product.shop}</h2>
          <a class="text-action" href="/store/${encodeURIComponent(decodeLabel(product.shop))}">Lihat semua</a>
        </div>
        <div class="product-grid">${product.related
          .map((item) => {
            rememberProducts([item]);
            return productMarkup(findProduct(item.id), false, { hideShop: true });
          })
          .join("")}</div>
      </section>`
    : "";

  page.innerHTML = `
    <a class="return-link" href="/"><span class="icon icon-arrow-left" aria-hidden="true"></span> Kembali ke beranda</a>
    <nav class="breadcrumbs" aria-label="Breadcrumb">
      <a href="/">Beranda</a>
      <span class="breadcrumb-sep" aria-hidden="true">/</span>
      <button type="button" data-category="${encode(product.category)}">${encode(product.category)}</button>
    </nav>
    <div id="product-presentation"></div>
    <section class="reviews" id="ulasan" aria-labelledby="reviews-title">
      <div class="section-heading">
        <div><h2 id="reviews-title">Ulasan pembeli</h2></div>
      </div>
      <div id="review-summary" class="review-summary" hidden></div>
      <div id="review-chips" class="review-chips" role="group" aria-label="Filter rating ulasan"></div>
      <div id="review-list"><span class="skeleton-block skeleton-line wide"></span><span class="skeleton-block skeleton-line medium"></span></div>
      <button type="button" class="button button-outline load-more" id="review-load-more" hidden>Muat ulasan lainnya</button>
    </section>
    ${relatedMarkup}`;

  const ref = params.get("ref");
  const attribution =
    ref && product.affiliateEnabled
      ? api("/merchandising/affiliate/visit", {
          ref,
          product: product.id,
        }).catch(() => {})
      : Promise.resolve();
  api("/merchandising/activity", { kind: "view", product: product.id }).catch(
    () => {},
  );
  const plainName = decodeLabel(product.name);
  const plainShop = decodeLabel(product.shop);
  renderProductView(
    get("#product-presentation"),
    {
      ...product,
      name: plainName,
      shop: plainShop,
      description: decodeLabel(product.description),
    },
    {
      initialVariant: params.get("variant"),
      wishlist: wishlistButton(product, true),
      mobileWishlist: wishlistButton(product, false),
      onNeedVariant: () => showToast("Pilih variasi produk terlebih dahulu."),
      copyVoucher: async (code) => {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(code).catch(() => {});
        }
        showToast(`Kode voucher ${code} disalin. Gunakan saat checkout.`);
      },
      share: async () => {
        const shareUrl = location.origin + `/product/${product.id}`;
        if (navigator.share) {
          try {
            await navigator.share({ title: plainName, url: shareUrl });
            return;
          } catch {}
        }
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(shareUrl).catch(() => {});
          showToast("Tautan produk disalin.");
        }
      },
      add: async (item, quantity) => {
        await attribution;
        addToCart(item.id, quantity, item.variantId);
      },
      buy: async (item, quantity) => {
        await attribution;
        showCheckout(product.shop, [{ ...item, quantity }]);
      },
      affiliate:
        product.affiliateEnabled && !product.isOwner
          ? async (inlineBox) => {
              try {
                const link = await api("/merchandising/affiliate/links", {
                  product: product.id,
                });
                const url =
                  location.origin + `/product/${product.id}?ref=${link.id}`;
                let copied = false;
                if (navigator.clipboard?.writeText) {
                  copied = await navigator.clipboard
                    .writeText(url)
                    .then(() => true)
                    .catch(() => false);
                }
                if (copied) {
                  showToast("Tautan affiliate disalin.");
                } else if (inlineBox) {
                  inlineBox.hidden = false;
                  inlineBox.innerHTML = `<label>Tautan affiliate kamu<input type="text" readonly value="${encode(url)}" onclick="this.select()" /></label>`;
                }
              } catch (error) {
                if (error.status === 401)
                  navigate(
                    "/users/login?next=" +
                      encodeURIComponent(location.pathname + location.search),
                  );
                else showToast(error.message);
              }
            }
          : null,
    },
  );
  tickPromotions();

  const reviewSummaryEl = get("#review-summary");
  const reviewChipsEl = get("#review-chips");
  const reviewList = get("#review-list");
  const reviewMoreBtn = get("#review-load-more");
  let activeRating = 0;
  let reviewOffset = 0;
  let reviewItems = [];
  const formatDate = (value) =>
    value
      ? new Date(value).toLocaleDateString("id-ID", {
          day: "numeric",
          month: "short",
          year: "numeric",
        })
      : "";

  function drawReviews() {
    reviewList.innerHTML =
      reviewItems
        .map(
          (review) => `<article class="review"><div class="review-head"><div class="review-author">
        <span class="profile-avatar" aria-hidden="true">${review.avatar_id ? `<img src="/cdn/img/u/${encodeURIComponent(review.avatar_id)}.webp" alt="" loading="lazy" decoding="async" width="36" height="36">` : encode(review.name.trim().slice(0, 1).toUpperCase())}</span>
        <div><strong>${encode(review.name)}</strong>${review.sample ? "" : "<small>Pembelian terverifikasi</small>"}</div>
        </div>${review.created_at ? `<time class="review-date">${formatDate(review.created_at)}</time>` : ""}</div>
        <span class="review-stars" aria-label="${review.rating} dari 5 bintang">${icon("star").repeat(review.rating)}</span><p>${encode(review.text)}</p>${
          Array.isArray(review.photos) && review.photos.length
            ? `<div class="review-photos">${review.photos
                .map(
                  (pid) =>
                    `<a href="/cdn/img/r/${encodeURIComponent(pid)}.webp" target="_blank" rel="noopener"><img src="/cdn/img/r/${encodeURIComponent(pid)}.webp" alt="Foto ulasan" width="68" height="68" loading="lazy" /></a>`,
                )
                .join("")}</div>`
            : ""
        }</article>`,
        )
        .join("") || "<p class=\"commerce-muted\">Belum ada ulasan untuk rating ini.</p>";
  }

  function loadReviews(append = false) {
    if (!append) {
      reviewOffset = 0;
      reviewItems = [];
      reviewList.innerHTML =
        '<span class="skeleton-block skeleton-line wide"></span><span class="skeleton-block skeleton-line medium"></span>';
    }
    const qs = new URLSearchParams({
      offset: String(reviewOffset),
      ...(activeRating ? { rating: String(activeRating) } : {}),
    });
    api(`/catalog/reviews/${product.id}?${qs}`)
      .then((result) => {
        if (!append && result.summary) {
          const { total, average, breakdown } = result.summary;
          if (total > 0) {
            reviewSummaryEl.hidden = false;
            reviewSummaryEl.innerHTML = `
              <div class="review-score-box">
                <strong>${average || "0.0"}</strong>
                <span>/ 5.0</span>
                <small>${total} ulasan</small>
              </div>
              <div class="review-bars">${[5, 4, 3, 2, 1]
                .map((s) => {
                  const count = breakdown?.[s] || 0;
                  const pct = total ? Math.round((count / total) * 100) : 0;
                  return `<div class="review-bar-row"><span>${s} ★</span><progress class="review-bar-progress" value="${pct}" max="100" aria-label="${pct}% ulasan ${s} bintang"></progress><small>${count}</small></div>`;
                })
                .join("")}</div>`;
            reviewChipsEl.innerHTML = [
              `<button type="button" class="category-chip" data-rfilter="0" aria-pressed="${activeRating === 0}">Semua (${total})</button>`,
              ...[5, 4, 3, 2, 1].map(
                (s) =>
                  `<button type="button" class="category-chip" data-rfilter="${s}" aria-pressed="${activeRating === s}">${s} ★ (${breakdown?.[s] || 0})</button>`,
              ),
            ].join("");
          }
        }
        reviewItems = append
          ? [...reviewItems, ...result.reviews]
          : result.reviews;
        reviewOffset = reviewItems.length;
        reviewMoreBtn.hidden = !result.hasMore;
        drawReviews();
      })
      .catch(() => {
        if (!append) reviewList.textContent = "Ulasan belum dapat dimuat.";
      });
  }
  reviewChipsEl.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-rfilter]");
    if (!btn) return;
    activeRating = Number(btn.dataset.rfilter);
    reviewChipsEl.querySelectorAll("[data-rfilter]").forEach((b) => {
      b.setAttribute("aria-pressed", String(Number(b.dataset.rfilter) === activeRating));
    });
    loadReviews(false);
  });
  reviewMoreBtn.addEventListener("click", () => loadReviews(true));
  loadReviews(false);
}

function productDetailSkeleton() {
  return `<a class="return-link" href="/"><span class="icon icon-arrow-left" aria-hidden="true"></span> Kembali ke beranda</a>
    <div class="detail-grid detail-skeleton" aria-hidden="true">
      <div class="detail-image"><span class="skeleton-block skeleton-image"></span></div>
      <div class="detail-info"><span class="skeleton-block skeleton-line short"></span><span class="skeleton-block skeleton-line wide title-line"></span>
        <span class="skeleton-block skeleton-line medium"></span><span class="skeleton-block skeleton-line wide"></span>
        <span class="skeleton-block skeleton-line wide"></span><span class="skeleton-block skeleton-line medium"></span></div>
      <div class="purchase-card"><span class="skeleton-block skeleton-line medium"></span><span class="skeleton-block skeleton-line wide"></span>
        <span class="skeleton-block skeleton-line wide"></span><span class="skeleton-block skeleton-button"></span><span class="skeleton-block skeleton-button"></span></div>
    </div><span class="sr-only" role="status">Detail produk sedang dimuat</span>
    <div class="detail-review-skeleton" aria-hidden="true"><span class="skeleton-block skeleton-line medium"></span>
      ${Array.from({ length: 3 }, () => '<span class="skeleton-block skeleton-line wide"></span>').join("")}</div>`;
}

const unselectedItems = new Set();
function cartGroups() {
  const shops = new Map();
  for (const [key, quantity] of cart) {
    const item = { ...cartProduct(key), quantity };
    if (!item.shop) continue;
    if (!shops.has(item.shop)) shops.set(item.shop, []);
    shops.get(item.shop).push(item);
  }
  return shops;
}

function selectedCartGroups() {
  const result = [];
  for (const [shop, items] of cartGroups()) {
    const picked = items.filter((item) => !unselectedItems.has(item.key));
    if (picked.length) result.push([shop, picked]);
  }
  return result;
}

function renderCartSelection() {
  const shops = [...cartGroups()];
  const allItems = shops.flatMap(([, items]) => items);
  const pickedGroups = selectedCartGroups();
  const pickedItems = pickedGroups.flatMap(([, items]) => items);

  for (const [shop, items] of shops) {
    const box = document.querySelector(`[data-shop="${CSS.escape(shop)}"]`);
    if (!box) continue;
    const count = items.filter((i) => !unselectedItems.has(i.key)).length;
    box.checked = count > 0 && count === items.length;
    box.indeterminate = count > 0 && count < items.length;
  }

  const checkbox = get("#select-all-shops");
  checkbox.checked = allItems.length > 0 && pickedItems.length === allItems.length;
  checkbox.indeterminate =
    pickedItems.length > 0 && pickedItems.length < allItems.length;

  const badItem = pickedItems.find(
    (item) => item.unavailable || item.quantity > item.stock,
  );
  const warning = get("#cart-warning");
  if (warning) {
    if (badItem) {
      warning.hidden = false;
      warning.textContent = badItem.unavailable
        ? "Ada produk yang perlu dipilih ulang variasinya."
        : badItem.stock === 0
          ? "Ada produk terpilih yang stoknya habis. Hapus centang untuk melanjutkan."
          : "Jumlah barang terpilih melebihi stok tersedia.";
    } else {
      warning.hidden = true;
      warning.textContent = "";
    }
  }

  get("#checkout-selected").disabled =
    pickedItems.length === 0 || Boolean(badItem);
  get("#checkout-selected").textContent = checkbox.checked
    ? `Checkout semua (${pickedItems.length})`
    : pickedItems.length
      ? `Checkout pilihan (${pickedItems.length})`
      : "Checkout pilihan";
  get("#cart-total").textContent = money(
    pickedItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
  );
}

function renderMiniCart(shops, count) {
  const popover = get("#mini-cart-popover");
  if (!popover) return;
  const flat = [...shops.values()].flat();
  const subtotal = flat.reduce((sum, item) => sum + item.price * item.quantity, 0);
  if (!flat.length) {
    popover.innerHTML = `
      <div class="mini-cart-head"><strong>Keranjang (0)</strong><a class="text-action" href="/cart">Lihat</a></div>
      <div class="mini-cart-empty">
        <p>Keranjang belanja masih kosong.</p>
        <a class="button button-primary button-sm" href="/products">Mulai belanja</a>
      </div>`;
    return;
  }
  popover.innerHTML = `
    <div class="mini-cart-head"><strong>Keranjang (${count})</strong><a class="text-action" href="/cart">Lihat</a></div>
    <ul class="mini-cart-list">
      ${flat
        .slice(0, 4)
        .map(
          (item) => `<li>
        <a href="/product/${item.id}" class="mini-cart-item">
          <img src="/cdn/img/p/${item.id}-160.webp" alt="" width="44" height="44" loading="lazy" />
          <div class="mini-cart-info">
            <strong>${encode(decodeLabel(item.name))}</strong>
            <small>${item.quantity} × ${money(item.price)}</small>
          </div>
        </a>
      </li>`,
        )
        .join("")}
    </ul>
    ${flat.length > 4 ? `<p class="mini-cart-more">+ ${flat.length - 4} produk lainnya di keranjang</p>` : ""}
    <div class="mini-cart-foot">
      <div><small>Total</small><strong>${money(subtotal)}</strong></div>
      <a class="button button-primary button-sm" href="/cart">Buka keranjang</a>
    </div>`;
}

(function bindHeaderCartPopover() {
  const wrap = get("#header-cart-wrap");
  const backdrop = get("#header-popover-backdrop");
  if (!wrap || !backdrop) return;
  let closeTimer = null;
  const open = () => {
    if (!matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    loadSecondaryCss();
    if (!get("#mini-cart-popover")?.childElementCount) renderMiniCart(cartGroups(), [...cart.values()].reduce((s, q) => s + q, 0));
    clearTimeout(closeTimer);
    wrap.classList.add("is-open");
    backdrop.classList.add("is-open");
  };
  const scheduleClose = () => {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      wrap.classList.remove("is-open");
      if (!get("#header-notif-wrap")?.classList.contains("is-open"))
        backdrop.classList.remove("is-open");
    }, 260);
  };
  wrap.addEventListener("mouseenter", open);
  wrap.addEventListener("mouseleave", scheduleClose);
  wrap.addEventListener("focusin", open);
  wrap.addEventListener("focusout", (event) => {
    if (!wrap.contains(event.relatedTarget)) scheduleClose();
  });
  wrap.addEventListener("click", (event) => {
    const link = event.target.closest("a[href]");
    if (link) {
      event.preventDefault();
      event.stopPropagation();
      const targetHref = link.getAttribute("href");
      wrap.classList.remove("is-open");
      backdrop.classList.remove("is-open");
      if (!navigate(targetHref)) {
        renderRoute();
        window.scrollTo(0, 0);
      }
    }
  });
})();

let notifPopoverCache = { at: 0, items: null };
let renderedNotifSig = "";
function renderMiniNotif(items) {
  const popover = get("#mini-notif-popover");
  if (!popover) return;
  const sig = items
    ? items
        .slice(0, 5)
        .map((n) => `${n.id}:${n.read_at ? 1 : 0}`)
        .join("|")
    : "__loading__";
  if (sig === renderedNotifSig && popover.childElementCount > 0) return;
  renderedNotifSig = sig;
  if (!items) {
    popover.innerHTML = `<div class="mini-cart-head"><strong>Notifikasi</strong><a class="text-action" href="/users/notifications">Lihat semua</a></div><div class="mini-cart-empty"><p>Memuat notifikasi...</p></div>`;
    return;
  }
  if (!items.length) {
    popover.innerHTML = `<div class="mini-cart-head"><strong>Notifikasi</strong><a class="text-action" href="/users/notifications">Lihat semua</a></div><div class="mini-cart-empty"><p>Belum ada notifikasi.</p></div>`;
    return;
  }
  popover.innerHTML = `
    <div class="mini-cart-head"><strong>Notifikasi terbaru</strong><a class="text-action" href="/users/notifications">Lihat semua</a></div>
    <ul class="mini-cart-list">
      ${items
        .slice(0, 5)
        .map(
          (n) => `<li>
        <a href="/users/notifications" class="mini-notif-item${n.read_at ? "" : " is-unread"}">
          <span class="mini-notif-dot" aria-hidden="true"></span>
          <div class="mini-cart-info">
            <p>${encode(n.message || "")}</p>
            <small>${new Date(n.created_at).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })}</small>
          </div>
        </a>
      </li>`,
        )
        .join("")}
    </ul>
    <div class="mini-cart-foot">
      <a class="button button-primary button-sm button-full" href="/users/notifications">Buka semua notifikasi</a>
    </div>`;
}

(function bindHeaderNotifPopover() {
  const wrap = get("#header-notif-wrap");
  const backdrop = get("#header-popover-backdrop");
  if (!wrap || !backdrop) return;
  let closeTimer = null;
  let fetchInFlight = false;
  const open = () => {
    if (!matchMedia("(hover: hover) and (pointer: fine)").matches || wrap.hidden)
      return;
    loadSecondaryCss();
    clearTimeout(closeTimer);
    wrap.classList.add("is-open");
    backdrop.classList.add("is-open");
    renderMiniNotif(notifPopoverCache.items);
    if (
      !fetchInFlight &&
      (!notifPopoverCache.items || Date.now() - notifPopoverCache.at > 20000)
    ) {
      fetchInFlight = true;
      api("/notifications")
        .then(({ notifications }) => {
          notifPopoverCache = { at: Date.now(), items: notifications || [] };
          renderMiniNotif(notifPopoverCache.items);
        })
        .catch(() => {})
        .finally(() => {
          fetchInFlight = false;
        });
    }
  };
  const scheduleClose = () => {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      wrap.classList.remove("is-open");
      if (!get("#header-cart-wrap")?.classList.contains("is-open"))
        backdrop.classList.remove("is-open");
    }, 260);
  };
  wrap.addEventListener("mouseenter", open);
  wrap.addEventListener("mouseleave", scheduleClose);
  wrap.addEventListener("focusin", open);
  wrap.addEventListener("focusout", (event) => {
    if (!wrap.contains(event.relatedTarget)) scheduleClose();
  });
  wrap.addEventListener("click", (event) => {
    const link = event.target.closest("a[href]");
    if (link) {
      event.preventDefault();
      event.stopPropagation();
      const targetHref = link.getAttribute("href");
      wrap.classList.remove("is-open");
      backdrop.classList.remove("is-open");
      if (!navigate(targetHref)) {
        renderRoute();
        window.scrollTo(0, 0);
      }
    }
  });
})();

function renderCart() {
  const shops = cartGroups();
  const count = [...cart.values()].reduce((sum, quantity) => sum + quantity, 0);
  get("#cart-count").textContent = count > 99 ? "99+" : count;
  get("#cart-count").hidden = count === 0;
  renderMiniCart(shops, count);
  get("#cart-empty").hidden = count > 0;
  get("#cart-items").hidden = count === 0;
  get("#cart-summary").hidden = count === 0;
  get("#cart-items").innerHTML = [...shops]
    .map(([shop, storeItems]) => {
      const storeSubtotal = storeItems
        .filter((i) => !unselectedItems.has(i.key))
        .reduce((s, i) => s + i.price * i.quantity, 0);
      return `
    <section class="cart-shop">
      <div class="cart-shop-head">
        <h3>
          <label class="cart-select"><input type="checkbox" data-shop="${shop}"> </label>
          <a class="cart-shop-link" href="/store/${encodeURIComponent(decodeLabel(shop))}">${shop}</a>
        </h3>
        <span class="cart-shop-subtotal">${money(storeSubtotal)}</span>
      </div>
      ${storeItems
        .map((item) => {
          const checked = !unselectedItems.has(item.key);
          const overStock = item.quantity > item.stock;
          return `<article class="cart-line${item.stock === 0 ? " is-sold-out" : ""}">
        <label class="cart-item-check"><input type="checkbox" data-item-check="${item.key}" ${checked ? "checked" : ""} aria-label="Pilih ${item.name}"></label>
        <div class="cart-thumb">${productImage(item)}</div>
        <div class="cart-line-info">
          <a href="/product/${item.id}${item.variantId ? "?variant=" + item.variantId : ""}">${item.name}</a>
          ${item.variant ? `<small>${encode(item.variant)}</small>` : ""}
          <div class="cart-line-price">
            <strong>${money(item.price)}</strong>
            ${item.offer ? `<del>${money(item.regularPrice)}</del><span class="product-flash-label">Flash Sale</span>` : ""}
          </div>
          ${
            overStock
              ? `<div class="cart-stock-alert"><small class="line-availability">${item.unavailable ? "Pilih kembali variasi produk" : item.stock === 0 ? "Stok habis" : `Stok tersedia ${item.stock}`}</small>${item.stock > 0 && !item.unavailable ? `<button type="button" class="text-action" data-clamp="${item.key}" data-max="${item.stock}">Sesuaikan ke ${item.stock}</button>` : ""}</div>`
              : ""
          }
          <div class="cart-controls">
            <div class="quantity">
              <button type="button" data-item="${item.key}" data-change="-1" aria-label="Kurangi jumlah ${item.name}" ${item.quantity === 1 ? "disabled" : ""}>${icon("minus")}</button>
              <span>${item.quantity}</span>
              <button type="button" data-item="${item.key}" data-change="1" aria-label="Tambah jumlah ${item.name}" ${item.quantity >= Math.min(item.stock, 50) ? "disabled" : ""}>${icon("plus")}</button>
            </div>
            <button class="text-action" type="button" data-move-wish="${item.key}" data-product-id="${item.id}">Simpan ke wishlist</button>
            <button class="text-action" type="button" data-remove="${item.key}" aria-label="Hapus ${item.name}">Hapus</button>
          </div>
        </div>
      </article>`;
        })
        .join("")}
    </section>`;
    })
    .join("");
  renderCartSelection();
}

function showCheckout(shop, items) {
  openCheckout([[shop, items]]);
}

function decodeLabel(value) {
  const element = document.createElement("textarea");
  element.innerHTML = value;
  return element.value;
}

function readCheckoutDraft() {
  try {
    const raw =
      localStorage.getItem(checkoutKey) ||
      sessionStorage.getItem(checkoutKey);
    const draft = JSON.parse(raw || "null");
    if (draft?.savedAt && Date.now() - draft.savedAt > 30 * 60000) {
      localStorage.removeItem(checkoutKey);
      sessionStorage.removeItem(checkoutKey);
      return { items: [], fromCart: false };
    }
    if (
      Array.isArray(draft?.items) &&
      draft.items.every(
        (item) =>
          Number.isSafeInteger(item?.id) &&
          Number.isSafeInteger(item.quantity) &&
          item.quantity > 0,
      )
    )
      return draft;
  } catch {}
  return { items: [], fromCart: false };
}

let checkoutDraft = readCheckoutDraft();
function checkoutGroups() {
  const shops = new Map();
  for (const { id, variantId, quantity } of checkoutDraft.items) {
    const item = cartProduct(lineKey(id, variantId));
    if (!item || !Number.isInteger(quantity) || quantity < 1) continue;
    if (!shops.has(item.shop)) shops.set(item.shop, []);
    shops.get(item.shop).push({
      id,
      variantId: variantId || null,
      variant: item.variant,
      photoId: item.photoId || null,
      name: decodeLabel(item.name),
      price: item.price,
      quantity,
    });
  }
  return [...shops].map(([shop, items]) => ({
    shop: decodeLabel(shop),
    items,
  }));
}

function finishCheckout() {
  if (checkoutDraft.fromCart) {
    for (const { id, variantId, quantity } of checkoutDraft.items) {
      const key = lineKey(id, variantId);
      const remaining = (cart.get(key) || 0) - quantity;
      if (remaining > 0) cart.set(key, remaining);
      else cart.delete(key);
    }
    persistCart();
  }
  checkoutDraft = { items: [], fromCart: false };
  localStorage.removeItem(checkoutKey);
  sessionStorage.removeItem(checkoutKey);
}

function openCheckout(groups, fromCart = false) {
  if (!groups.length) return;
  checkoutDraft = {
    fromCart,
    savedAt: Date.now(),
    items: groups.flatMap(([, items]) =>
      items.map(({ id, variantId, quantity }) => ({ id, variantId, quantity })),
    ),
  };
  localStorage.setItem(checkoutKey, JSON.stringify(checkoutDraft));
  sessionStorage.setItem(checkoutKey, JSON.stringify(checkoutDraft));
  if (sessionLoaded && !currentSessionUser) {
    navigate("/users/login?next=/checkout");
    return;
  }
  if (currentPath() === "/checkout") renderRoute();
  else navigate("/checkout");
}

function syncCartToServer(merge = false) {
  if (!currentSessionUser) return Promise.resolve();
  const items = [...cart].map(([key, quantity]) => ({ key, quantity }));
  return api("/cart/sync", { items, merge })
    .then(async ({ items: serverItems }) => {
      cart.clear();
      for (const entry of serverItems) cart.set(entry.key, entry.quantity);
      localStorage.setItem(cartKey, JSON.stringify([...cart]));
      const missing = serverItems
        .map(({ productId }) => productId)
        .filter((id) => !findProduct(id));
      if (missing.length) await hydrateIds(missing, true);
      else renderCart();
    })
    .catch(() => {});
}

function syncWishlistToServer(merge = false) {
  if (!currentSessionUser) return Promise.resolve();
  return api("/wishlist/sync", { ids: [...wishlist], merge })
    .then(async ({ ids }) => {
      wishlist.clear();
      for (const id of ids) wishlist.add(id);
      localStorage.setItem(wishlistKey, JSON.stringify([...wishlist]));
      const missing = ids.filter((id) => !findProduct(id));
      if (missing.length) await hydrateIds(missing, true);
      else renderWishlist();
    })
    .catch(() => {});
}

function persistCart() {
  localStorage.setItem(cartKey, JSON.stringify([...cart]));
  renderCart();
  if (currentSessionUser) syncCartToServer(false);
}

function addToCart(id, quantity = 1, variantId = null) {
  const key = lineKey(id, variantId);
  const product = cartProduct(key);
  if (!product) return;
  if (product.unavailable && !variantId) {
    navigate(`/product/${id}`);
    return;
  }
  const nextQuantity = (cart.get(key) || 0) + quantity;
  if (nextQuantity > Math.min(product.stock, 50)) {
    showToast("Jumlah di keranjang melebihi stok yang tersedia.");
    return;
  }
  cart.set(key, nextQuantity);
  unselectedItems.delete(key);
  persistCart();
  showToast(`${decodeLabel(product.name)} ditambahkan ke keranjang`, {
    label: "Lihat keranjang",
    onClick: () => navigate("/cart"),
  });
}

let toastActionHandler = null;
function showToast(message, action = null) {
  const toast = get("#toast");
  const textEl = get("#toast-text");
  const actionBtn = get("#toast-action");
  if (textEl) textEl.textContent = message;
  else toast.textContent = message;
  toastActionHandler = action?.onClick || null;
  if (actionBtn) {
    actionBtn.textContent = action?.label || "";
    actionBtn.hidden = !action;
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
    toastActionHandler = null;
  }, action ? 5000 : 3200);
}
get("#toast-action")?.addEventListener("click", () => {
  const fn = toastActionHandler;
  toastActionHandler = null;
  get("#toast").hidden = true;
  clearTimeout(toastTimer);
  fn?.();
});

function updateWishlist(id, forceAdd = false) {
  const product = findProduct(id);
  if (!product) return;
  const saved = forceAdd ? true : !wishlist.has(product.id);
  if (saved) wishlist.add(product.id);
  else wishlist.delete(product.id);
  localStorage.setItem(wishlistKey, JSON.stringify([...wishlist]));
  document.querySelectorAll(`[data-save="${product.id}"]`).forEach((button) => {
    button.setAttribute("aria-pressed", String(saved));
    const span = button.querySelector("span:last-child");
    if (span && !span.classList.contains("icon"))
      span.textContent = saved ? "Tersimpan" : "Simpan";
  });
  renderWishlist();
  if (currentSessionUser) syncWishlistToServer(false);
  showToast(
    saved ? "Produk disimpan ke wishlist." : "Produk dihapus dari wishlist.",
  );
}

const views = [
  "#storefront",
  "#products-page",
  "#product-page",
  "#account-page",
  "#wishlist-page",
  "#search-page",
  "#checkout-page",
  "#store-page",
  "#cart-page",
  "#payment-page",
  "#digital-page",
  "#flash-page",
  "#notfound-page",
];
const catalogSection = get("#produk");
let browsingStore = "";
const missingProducts = new Set();
const loadingProducts = new Set();
const accountModes = {
  "": "masuk",
  login: "masuk",
  register: "daftar",
  recover: "pulihkan",
  "recover-wa": "pulihkan-wa",
  profile: "profil",
  addresses: "alamat",
  orders: "pesanan",
  chat: "chat",
  notifications: "notifikasi",
  store: "toko",
  wallet: "wallet",
  affiliate: "affiliate",
  help: "bantuan",
  admin: "admin",
};
const accountTitles = {
  masuk: "Akun saya",
  daftar: "Daftar akun",
  pulihkan: "Pulihkan akun",
  "pulihkan-wa": "Pulihkan lewat WhatsApp",
  profil: "Edit profil",
  alamat: "Alamat pengiriman",
  pesanan: "Pesanan saya",
  chat: "Chat penjual",
  notifikasi: "Notifikasi",
  toko: "Toko saya",
  "toko-editor": "Kelola produk",
  wallet: "Wallet",
  affiliate: "Affiliate",
  bantuan: "Bantuan",
  admin: "Panel admin",
};

function renderRoute() {
  const path = currentPath();
  const [first = "", second = "", third = "", fourth = ""] = path
    .split("/")
    .filter(Boolean);
  const params = new URLSearchParams(location.search);
  if (first === "digital" && params.get("sandbox") === "1") {
    params.delete("sandbox");
    params.set("mode", "uji");
    navigate(`${path}?${params}${location.hash}`, { replace: true });
    return;
  }
  const wasSearching = !get("#search-page").hidden;
  const wasBrowsing = !get("#products-page").hidden;
  let view = "#storefront";
  let product = null;
  let accountMode = "masuk";
  let storeName = "";

  if (first === "products") view = "#products-page";
  else if (first === "digital") view = "#digital-page";
  else if (first === "flash-sale") view = "#flash-page";
  else if (first === "search") view = "#search-page";
  else if (first === "cart") view = "#cart-page";
  else if (first === "wishlist") view = "#wishlist-page";
  else if (first === "checkout") view = "#checkout-page";
  else if (first === "payment") view = "#payment-page";
  else if (first === "chat") {
    view = "#account-page";
    accountMode = "chat";
  } else if (first === "bantuan") {
    view = "#account-page";
    accountMode = "bantuan";
  } else if (first === "users") {
    if (second === "chat") {
      navigate("/chat" + location.search, { replace: true });
      return;
    }
    if (second === "help") {
      navigate("/bantuan" + location.search, { replace: true });
      return;
    }
    view = "#account-page";
    accountMode = accountModes[second] || "masuk";
    if (
      second === "store" &&
      third === "products" &&
      (fourth === "new" || /^\d{1,10}$/.test(fourth))
    )
      accountMode = "toko-editor";
  } else if (first === "store") {
    view = "#store-page";
    storeName = decodePart(second);
  } else if (first === "product") {
    const id = Number(second);
    const valid = /^\d{1,10}$/.test(second || "") && id > 0 && id <= 2147483647;
    const found = valid ? findProduct(id) : null;
    product = found?.variants ? found : null;
    view = valid ? "#product-page" : "#notfound-page";
    if (
      valid &&
      !product &&
      !missingProducts.has(second) &&
      !loadingProducts.has(second)
    ) {
      const routePath = path;
      loadingProducts.add(second);
      api("/catalog/products/" + id)
        .then(({ product }) => rememberProducts([product]))
        .catch(() => {
          missingProducts.add(second);
          if (currentPath() === routePath)
            showToast("Produk belum dapat dimuat.");
        })
        .finally(() => {
          loadingProducts.delete(second);
          if (currentPath() === routePath) renderRoute();
        });
    }
  } else if (first) view = "#notfound-page";

  if (view !== "#storefront") loadSecondaryCss();
  for (const selector of views) get(selector).hidden = selector !== view;
  get("#catalog-tabs").hidden =
    view === "#search-page" || view === "#products-page";
  get("#search-form").hidden = view === "#account-page";
  get(".site-header").classList.toggle(
    "account-header",
    view === "#account-page",
  );
  const parent =
    view === "#search-page"
      ? get("#search-results")
      : view === "#products-page"
        ? get("#products-page")
        : get("#storefront");
  if (catalogSection.parentNode !== parent) parent.append(catalogSection);

  if (view === "#search-page") {
    query = params.get("q") || "";
    searchType = params.get("type") === "stores" ? "stores" : "products";
    const storeMode = searchType === "stores";
    searchFilters = {
      category: params.get("category") || "",
      minPrice: params.get("minPrice") || "",
      maxPrice: params.get("maxPrice") || "",
      location:
        params.get(storeMode ? "storeLocation" : "location")?.slice(0, 60) ||
        "",
      rating: params.get(storeMode ? "storeRating" : "rating") || "",
    };
    activeCategory = searchFilters.category || "Semua";
    const sort = params.get("sort");
    const storeSort = params.get("storeSort");
    get("#sort-select").value = ["lowest", "highest"].includes(sort)
      ? sort
      : "featured";
    get("#store-sort-select").value = storeSort === "name" ? "name" : "featured";
    get("#search-input").value = query;
    get("#search-page-title").textContent = query
      ? `Hasil pencarian “${query}”`
      : "Cari produk dan toko";
    renderSearchCategories();
    get("#search-category").value = searchFilters.category;
    get("#search-min-price").value = searchFilters.minPrice;
    get("#search-max-price").value = searchFilters.maxPrice;
    get("#search-product-filters").hidden = storeMode;
    get("#search-filter-title").textContent = storeMode
      ? "Filter toko"
      : "Filter produk";
    get("#search-rating-label").textContent = storeMode
      ? "Rating rata-rata produk toko"
      : "Rating produk";
    get("#search-rating").value = searchFilters.rating;
    setSearchLocations();
    renderSearchActiveChips(params, storeMode);
    if (!searchLocationsRequest) {
      searchLocationsRequest = api("/catalog/locations")
        .then(({ locations }) => {
          searchLocations = locations;
          if (currentPath() === "/search") setSearchLocations();
        })
        .catch(() => {
          searchLocationsRequest = null;
        });
    }
    get("#search-type-tabs")
      .querySelectorAll("[data-search-type]")
      .forEach((tab) => {
        tab.setAttribute(
          "aria-pressed",
          String(tab.dataset.searchType === searchType),
        );
      });
    catalogSection.hidden = searchType === "stores";
    get("#store-search-results").hidden = searchType !== "stores";
    if (searchType === "stores") loadStoreSearch(query);
    else renderCatalog();
  } else if (view === "#products-page") {
    catalogSection.hidden = false;
    get("#store-search-results").hidden = true;
    query = params.get("q") || "";
    const category = params.get("category") || "";
    searchFilters = {
      category,
      minPrice: params.get("minPrice") || "",
      maxPrice: params.get("maxPrice") || "",
      location: params.get("location")?.slice(0, 60) || "",
      rating: params.get("rating") || "",
      inStock: params.get("inStock") === "1" ? "1" : "",
    };
    activeCategory = category || "Semua";
    const sort = params.get("sort");
    get("#sort-select").value = [
      "bestselling",
      "newest",
      "rating",
      "lowest",
      "highest",
    ].includes(sort)
      ? sort
      : "featured";
    get("#search-input").value = query;
    if (get("#products-min-price"))
      get("#products-min-price").value = searchFilters.minPrice;
    if (get("#products-max-price"))
      get("#products-max-price").value = searchFilters.maxPrice;
    if (get("#products-rating"))
      get("#products-rating").value = searchFilters.rating;
    if (get("#products-in-stock"))
      get("#products-in-stock").checked = searchFilters.inStock === "1";
    setSearchLocations();
    if (!searchLocationsRequest) {
      searchLocationsRequest = api("/catalog/locations")
        .then(({ locations }) => {
          searchLocations = locations;
          setSearchLocations();
        })
        .catch(() => {
          searchLocationsRequest = null;
        });
    }
    renderCategoryDirectory();
    renderCatalog();
  } else if (view === "#storefront") {
    catalogSection.hidden = false;
    renderFlash();
    if (wasSearching || wasBrowsing || query || activeCategory !== "Semua") {
      resetCatalogState();
      renderCatalog();
    } else if (!pages.get(get("#product-grid"))?.home) renderCatalog();
  } else if (view === "#wishlist-page") {
    renderWishlist();
  } else if (view === "#cart-page") {
    renderCart();
    const cartIds = [...cart.keys()].map((key) =>
      Number(validLine.exec(key)?.[1]),
    );
    if (cartIds.length && !cartRefreshInFlight) {
      cartRefreshInFlight = true;
      hydrateIds(cartIds, true).finally(() => {
        cartRefreshInFlight = false;
      });
    }
  }
  if (view !== "#search-page" && view !== "#products-page") {
    get("#search-input").value = "";
  }
  if (view === "#flash-page") renderFlash(true);
  if (view === "#digital-page") {
    let testStatus = null;
    if (params.get("mode") === "uji") {
      testStatus = params.get("hasil") === "gagal" ? "failed" : "successful";
    }
    const expectedPath = path;
    loadAccountModule()
      .then((mod) => {
        if (currentPath() !== expectedPath) return;
        mod.mountDigitalServices(second, testStatus);
      })
      .catch(() => {});
  } else if (accountModule) accountModule.mountDigitalServices(null);
  get('#sort-select option[value="featured"]').textContent =
    view === "#search-page" ? "Paling sesuai" : "Rekomendasi";

  if (view === "#product-page") {
    const page = get("#product-page");
    if (product) {
      const viewKey = `${product.id}:${params.get("ref") || ""}:${params.get("variant") || ""}`;
      if (page.dataset.productId !== viewKey) {
        renderProduct(product, params);
        page.dataset.productId = viewKey;
      }
    } else if (missingProducts.has(second)) {
      page.innerHTML = `<a class="return-link" href="/"><span class="icon icon-arrow-left" aria-hidden="true"></span> Kembali ke beranda</a>
        <div class="empty-state"><p>Produk tidak ditemukan.</p><a class="text-action" href="/">Kembali ke beranda</a></div>`;
      page.dataset.productId = "missing";
    } else {
      page.innerHTML = productDetailSkeleton();
      page.dataset.productId = "loading";
    }
  } else get("#product-page").dataset.productId = "";
  if (view === "#account-page") {
    const sectionAccount = [
      "profil",
      "alamat",
      "pesanan",
      "chat",
      "notifikasi",
      "toko",
      "toko-editor",
      "wallet",
      "affiliate",
      "bantuan",
      "admin",
    ].includes(accountMode);
    get("#account-title").textContent =
      accountTitles[accountMode] || "Akun saya";
    const backLink = get("#account-page .return-link");
    backLink.setAttribute(
      "href",
      accountMode === "chat" || accountMode === "bantuan"
        ? "/"
        : accountMode === "toko-editor"
          ? "/users/store?tab=products"
          : sectionAccount
            ? "/users"
            : "/",
    );
    backLink.textContent =
      accountMode === "chat" || accountMode === "bantuan"
        ? "Kembali ke beranda"
        : accountMode === "toko-editor"
          ? "Kembali ke produk toko"
          : sectionAccount
            ? "Kembali ke akun"
            : "Beranda";
    get("#account-page").classList.toggle(
      "store-editor-page",
      accountMode === "toko-editor",
    );
    get("#account-page").classList.toggle(
      "store-workspace-page",
      accountMode === "toko",
    );
    get("#account-page").classList.toggle(
      "standalone-chat-page",
      accountMode === "chat" || accountMode === "bantuan",
    );
    const expectedPath = path;
    const accountApp = get("#account-app");
    if (!accountModule && accountApp && !accountApp.childElementCount) {
      accountApp.innerHTML =
        '<div class="account-card account-loading-card" aria-busy="true"><span class="skeleton-block skeleton-line short"></span><span class="skeleton-block skeleton-line wide"></span><span class="skeleton-block skeleton-line medium"></span></div>';
    }
    loadAccountModule()
      .then((mod) => {
        if (currentPath() !== expectedPath) return;
        mod.mountAccount(accountMode, params.get("next") || "", {
          editorId: fourth,
          storeTab: params.get("tab"),
          chatSearch: location.search,
        });
      })
      .catch(() => {
        if (currentPath() !== expectedPath || !accountApp || accountModule) return;
        accountApp.innerHTML =
          '<section class="account-card account-form"><h3>Halaman perlu dimuat ulang</h3><p class="commerce-muted">Gagal memuat modul akun. Muat ulang halaman untuk melanjutkan.</p><button type="button" class="button button-primary" data-reload-page>Muat ulang</button></section>';
        accountApp
          .querySelector("[data-reload-page]")
          ?.addEventListener("click", () => location.reload());
      });
  }
  if (view === "#checkout-page") {
    loadAccountModule()
      .then(async (mod) => {
        await hydrationPromise;
        if (currentPath() !== "/checkout") return;
        const groups = checkoutGroups();
        if (!groups.length) mod.mountCheckout([]);
        else {
          mod.mountCheckoutLoading();
          api("/checkout/options")
            .then(({ addresses, methods, walletBalance }) => {
              if (currentPath() !== "/checkout") return;
              mod.mountCheckout(groups, {
                addresses,
                methods,
                walletBalance,
                onCreated: finishCheckout,
              });
            })
            .catch((error) => {
              if (currentPath() !== "/checkout") return;
              if (error.status === 401)
                navigate("/users/login?next=/checkout", { replace: true });
              else mod.mountCheckoutFailed(error.message);
            });
        }
      })
      .catch(() => {});
  }
  if (view === "#payment-page") {
    const paymentId =
      second && second !== "finish"
        ? decodePart(second)
        : params.get("order_id") ||
          sessionStorage.getItem(paymentKey) ||
          "";
    const expectedPath = path;
    loadAccountModule()
      .then((mod) => {
        if (currentPath() !== expectedPath) return;
        mod.mountPayment(paymentId);
      })
      .catch(() => {});
  }
  if (view === "#store-page") {
    browsingStore = storeName;
    storeQuery = params.get("q") || "";
    storeCategory = params.get("category") || "";
    storeSort = params.get("sort") || "featured";
    get("#store-title").textContent = storeName || "Toko";
    if (get("#store-avatar"))
      get("#store-avatar").textContent = (storeName || "T")
        .trim()
        .slice(0, 1)
        .toUpperCase();
    get("#store-description").innerHTML =
      '<span class="skeleton-block skeleton-line wide"></span><span class="sr-only" role="status">Informasi toko sedang dimuat</span>';
    if (get("#store-stats")) get("#store-stats").innerHTML = "";
    if (get("#store-vouchers")) get("#store-vouchers").hidden = true;
    if (get("#store-search-input")) get("#store-search-input").value = storeQuery;
    if (get("#store-page-sort")) get("#store-page-sort").value = storeSort;
    if (get("#store-toolbar")) get("#store-toolbar").hidden = !storeName;
    if (storeName) {
      loadStoreProducts(false);
    } else {
      get("#store-grid").innerHTML =
        '<div class="empty-state"><p>Toko tidak ditemukan.</p><a class="button button-primary" href="/products">Lihat katalog</a></div>';
    }
    const storePath = path;
    api("/catalog/store?name=" + encodeURIComponent(storeName))
      .then(({ store }) => {
        if (currentPath() !== storePath) return;
        const avatarEl = get("#store-avatar");
        if (avatarEl && store.avatar_id) {
          avatarEl.innerHTML = `<img src="/cdn/img/s/${encodeURIComponent(store.avatar_id)}.webp" alt="${encode(store.name || storeName)}" width="64" height="64" decoding="async" />`;
        }
        get("#store-description").textContent = store.description || "";
        const stats = [
          store.city ? `${encode(store.city)}` : "",
          store.rating ? `${encode(String(store.rating))} ★` : "",
          `${store.product_count || 0} produk`,
          store.total_sold ? `${store.total_sold} terjual` : "",
        ].filter(Boolean);
        if (get("#store-stats"))
          get("#store-stats").innerHTML = stats
            .map((s) => `<span>${s}</span>`)
            .join("");
        const vEl = get("#store-vouchers");
        if (vEl && store.vouchers?.length) {
          vEl.hidden = false;
          vEl.innerHTML = store.vouchers
            .map(
              (v) =>
                `<button type="button" class="voucher-pill" data-store-voucher="${encode(v.code)}"><strong>${encode(v.code)}</strong><span>${v.kind === "fixed" ? `Potongan ${money(v.value)}` : `Diskon ${v.value}%`}${v.minimum ? ` · Min. ${money(v.minimum)}` : ""}</span></button>`,
            )
            .join("");
        }
        const catEl = get("#store-categories");
        if (catEl && store.categories?.length > 1) {
          catEl.hidden = false;
          catEl.innerHTML = [
            `<button type="button" class="category-chip" data-store-cat="" aria-pressed="${!storeCategory}">Semua (${store.product_count})</button>`,
            ...store.categories.map(
              (c) =>
                `<button type="button" class="category-chip" data-store-cat="${encode(c.name)}" aria-pressed="${storeCategory === c.name}">${encode(c.name)} <small>${c.count}</small></button>`,
            ),
          ].join("");
        } else if (catEl) {
          catEl.hidden = true;
        }
      })
      .catch(() => {
        if (currentPath() !== storePath) return;
        get("#store-title").textContent = "Toko tidak ditemukan";
        get("#store-description").textContent =
          "Toko yang kamu cari tidak tersedia atau sudah tidak aktif.";
        if (get("#store-toolbar")) get("#store-toolbar").hidden = true;
        if (get("#store-categories")) get("#store-categories").hidden = true;
        get("#store-grid").innerHTML =
          '<div class="empty-state"><p>Toko tidak ditemukan.</p><a class="button button-primary" href="/products">Jelajahi katalog</a></div>';
        get("#store-load-more").hidden = true;
      });
  }

  const mobileRoute =
    view === "#account-page"
      ? "/users"
      : view === "#wishlist-page"
        ? "/wishlist"
        : view === "#products-page" || view === "#search-page"
          ? "/products"
          : view === "#storefront"
            ? "/"
            : "";
  document.querySelectorAll(".mobile-nav a").forEach((link) => {
    if (mobileRoute && link.getAttribute("href") === mobileRoute)
      link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  document.body.classList.toggle("on-product-page", view === "#product-page");
  document.title =
    view === "#product-page"
      ? product
        ? `${decodeLabel(product.name)} | Lapak Serba Ada`
        : "Produk | Lapak Serba Ada"
      : view === "#products-page"
        ? "Katalog produk | Lapak Serba Ada"
        : view === "#search-page"
          ? query
            ? `Hasil pencarian "${query}" | Lapak Serba Ada`
            : "Cari produk | Lapak Serba Ada"
          : view === "#cart-page"
            ? "Keranjang | Lapak Serba Ada"
            : view === "#wishlist-page"
              ? "Wishlist | Lapak Serba Ada"
              : view === "#checkout-page"
                ? "Checkout | Lapak Serba Ada"
                : view === "#payment-page"
                  ? "Status pembayaran | Lapak Serba Ada"
                  : view === "#account-page"
                    ? `${accountTitles[accountMode] || "Akun saya"} | Lapak Serba Ada`
                    : view === "#store-page"
                      ? `${storeName || "Toko"} | Lapak Serba Ada`
                      : view === "#notfound-page"
                        ? "Halaman tidak ditemukan | Lapak Serba Ada"
                        : view === "#digital-page"
                          ? "Pulsa & Tagihan | Lapak Serba Ada"
                          : view === "#flash-page"
                            ? "Flash Sale | Lapak Serba Ada"
                            : "Lapak Serba Ada | Marketplace toko lokal";

  const anchor = decodePart(location.hash.slice(1));
  if (anchor) {
    const target = document.getElementById(anchor);
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  } else window.scrollTo(0, 0);
}

function resetCatalogState() {
  activeCategory = "Semua";
  query = "";
  searchFilters = { category: "", minPrice: "", maxPrice: "" };
  get("#search-input").value = "";
  get("#sort-select").value = "featured";
  get("#search-category").value = "";
  get("#search-min-price").value = "";
  get("#search-max-price").value = "";
}

function resetCatalog() {
  resetCatalogState();
  navigate("/products");
}

function activeCategoriesList() {
  const populated = catalogCategories.filter(({ count }) => count > 0);
  return populated.length ? populated : catalogCategories;
}

function renderHomeCategoryTabs() {
  const active = activeCategoriesList();
  const visible = active.slice(0, 8);
  const tabs = ["Semua", ...visible.map(({ name }) => name)];
  if (activeCategory !== "Semua" && !tabs.includes(activeCategory))
    tabs.push(activeCategory);
  get("#catalog-tabs").innerHTML =
    tabs
      .map(
        (category) =>
          `<button type="button" data-category="${encode(category)}" aria-pressed="${category === activeCategory}">${encode(category)}</button>`,
      )
      .join("") +
    (active.length > 8
      ? '<a class="catalog-tabs-all" href="/products">Semua kategori</a>'
      : "");
}

function renderCategoryDirectory() {
  const list = get("#category-directory-list");
  const filterInput = get("#category-filter-input");
  if (!list) return;
  const active = activeCategoriesList();
  const term = categoryFilterQuery.trim().toLocaleLowerCase("id");
  filterInput.hidden = active.length <= 10;
  const filtered = term
    ? active.filter(({ name }) => name.toLocaleLowerCase("id").includes(term))
    : active;
  const totalCount = active.reduce((s, c) => s + Number(c.count || 0), 0);
  const allChip = `<button type="button" class="category-chip" data-category="Semua" aria-pressed="${activeCategory === "Semua"}"><span>Semua</span>${totalCount > 0 ? `<small>${totalCount}</small>` : ""}</button>`;
  const chips = filtered
    .map(
      ({ name, count }) =>
        `<button type="button" class="category-chip" data-category="${encode(name)}" aria-pressed="${activeCategory === name}"><span>${encode(name)}</span>${count > 0 ? `<small>${count}</small>` : ""}</button>`,
    )
    .join("");
  list.innerHTML =
    (term ? "" : allChip) +
    (chips || '<span class="commerce-muted">Kategori tidak ditemukan.</span>');
}

function renderSearchCategories() {
  const field = get("#search-category");
  if (!field) return;
  const names = [
    ...new Set([
      ...activeCategoriesList().map(({ name }) => name),
      searchFilters.category,
    ].filter(Boolean)),
  ];
  field.replaceChildren(
    new Option("Semua kategori", ""),
    ...names.map((name) => new Option(name, name)),
  );
  field.value = searchFilters.category;
}

function renderAllCategoryControls() {
  renderHomeCategoryTabs();
  renderCategoryDirectory();
  renderSearchCategories();
}

renderAllCategoryControls();
get("#category-filter-input")?.addEventListener("input", (event) => {
  categoryFilterQuery = event.target.value;
  renderCategoryDirectory();
});
setTimeout(() => {
  api("/catalog/categories")
    .then(({ categories: found }) => {
      if (Array.isArray(found) && found.length) {
        catalogCategories = found;
        requestAnimationFrame(renderAllCategoryControls);
      }
    })
    .catch(() => {});
}, 80);
const compactFilters = matchMedia("(max-width: 760px)");
const filterPanel = get(".search-filters");
filterPanel.open = !compactFilters.matches;
compactFilters.addEventListener("change", () => {
  filterPanel.open = !compactFilters.matches;
});
let searchLocations = [],
  searchLocationsRequest = null;
function setSearchLocations() {
  for (const [sel, val] of [
    ["#search-location", searchFilters.location || ""],
    ["#products-location", searchFilters.location || ""],
  ]) {
    const field = get(sel);
    if (!field) continue;
    const locations = [...new Set([...searchLocations, val].filter(Boolean))];
    field.replaceChildren(
      new Option("Semua lokasi", ""),
      ...locations.map((city) => new Option(city, city)),
    );
    field.value = val;
  }
}

let storeQuery = "";
let storeCategory = "";
let storeSort = "featured";
function loadStoreProducts(append = false) {
  if (!browsingStore) return;
  loadProductPage(
    get("#store-grid"),
    get("#store-load-more"),
    {
      store: browsingStore,
      q: storeQuery,
      category: storeCategory,
      sort: storeSort,
    },
    append && pages.get(get("#store-grid"))?.offset > 0,
  );
}
get("#store-search-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  storeQuery = get("#store-search-input").value.trim();
  const params = new URLSearchParams(location.search);
  if (storeQuery) params.set("q", storeQuery);
  else params.delete("q");
  navigate(currentPath() + (params.toString() ? "?" + params : ""), { replace: true });
});
get("#store-page-sort")?.addEventListener("change", (event) => {
  storeSort = event.target.value;
  const params = new URLSearchParams(location.search);
  if (storeSort && storeSort !== "featured") params.set("sort", storeSort);
  else params.delete("sort");
  navigate(currentPath() + (params.toString() ? "?" + params : ""), { replace: true });
});
get("#store-categories")?.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-store-cat]");
  if (!btn) return;
  storeCategory = btn.dataset.storeCat || "";
  const params = new URLSearchParams(location.search);
  if (storeCategory) params.set("category", storeCategory);
  else params.delete("category");
  navigate(currentPath() + (params.toString() ? "?" + params : ""), { replace: true });
});
get("#store-vouchers")?.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-store-voucher]");
  if (!btn) return;
  const code = btn.dataset.storeVoucher;
  if (navigator.clipboard?.writeText)
    await navigator.clipboard.writeText(code).catch(() => {});
  showToast(`Kode voucher ${code} disalin. Gunakan saat checkout.`);
});

get("#products-filter-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = Object.fromEntries(new FormData(event.currentTarget));
  if (
    form.minPrice &&
    form.maxPrice &&
    Number(form.minPrice) > Number(form.maxPrice)
  ) {
    showToast("Harga maksimum tidak boleh kurang dari harga minimum.");
    return;
  }
  const params = new URLSearchParams(location.search);
  for (const key of ["minPrice", "maxPrice", "location", "rating"]) {
    if (form[key]) params.set(key, form[key]);
    else params.delete(key);
  }
  if (get("#products-in-stock")?.checked) params.set("inStock", "1");
  else params.delete("inStock");
  const target = "/products" + (params.toString() ? "?" + params : "");
  if (!navigate(target, { replace: true })) renderRoute();
});
get("#products-filter-reset")?.addEventListener("click", () => {
  const params = new URLSearchParams(location.search);
  for (const key of ["minPrice", "maxPrice", "location", "rating", "inStock"])
    params.delete(key);
  const target = "/products" + (params.toString() ? "?" + params : "");
  if (!navigate(target, { replace: true })) renderRoute();
});

const recentSearchKey = "lsa-recent-searches";
function readRecentSearches() {
  try {
    const arr = JSON.parse(localStorage.getItem(recentSearchKey) || "[]");
    return Array.isArray(arr) ? arr.filter((s) => typeof s === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}
function saveRecentSearch(term) {
  const cleanTerm = term.trim();
  if (cleanTerm.length < 2) return;
  const next = [
    cleanTerm,
    ...readRecentSearches().filter(
      (s) => s.toLowerCase() !== cleanTerm.toLowerCase(),
    ),
  ].slice(0, 5);
  localStorage.setItem(recentSearchKey, JSON.stringify(next));
}
let suggestTimer = null;
let suggestReqId = 0;
const searchInputEl = get("#search-input");
const searchSuggestEl = get("#search-suggest");
function closeSuggest() {
  if (searchSuggestEl) searchSuggestEl.hidden = true;
}
function renderEmptySuggest() {
  if (!searchSuggestEl) return;
  const recent = readRecentSearches();
  const popular = activeCategoriesList().slice(0, 6);
  if (!recent.length && !popular.length) {
    searchSuggestEl.hidden = true;
    return;
  }
  searchSuggestEl.innerHTML = `
    ${
      recent.length
        ? `<div class="suggest-group"><div class="suggest-head"><span>Pencarian terakhir</span><button type="button" class="text-action" data-clear-recent>Hapus</button></div>${recent
            .map(
              (term) =>
                `<button type="button" class="suggest-item" data-suggest-q="${encode(term)}"><span class="icon icon-search" aria-hidden="true"></span><span>${encode(term)}</span></button>`,
            )
            .join("")}</div>`
        : ""
    }
    <div class="suggest-group"><div class="suggest-head"><span>Kategori populer</span></div><div class="suggest-chips">${popular
      .map(
        (c) =>
          `<button type="button" class="category-chip" data-suggest-cat="${encode(c.name)}">${encode(c.name)}</button>`,
      )
      .join("")}</div></div>`;
  searchSuggestEl.hidden = false;
}
async function fetchSuggest(term) {
  const reqId = ++suggestReqId;
  try {
    const data = await api("/catalog/suggest?q=" + encodeURIComponent(term));
    if (reqId !== suggestReqId || !searchSuggestEl) return;
    const hasAny =
      data.products.length || data.categories.length || data.stores.length;
    if (!hasAny) {
      searchSuggestEl.innerHTML = `<div class="suggest-group"><button type="button" class="suggest-item" data-suggest-q="${encode(term)}"><span class="icon icon-search" aria-hidden="true"></span><span>Cari "${encode(term)}"</span></button></div>`;
      searchSuggestEl.hidden = false;
      return;
    }
    searchSuggestEl.innerHTML = `
      ${
        data.products.length
          ? `<div class="suggest-group"><div class="suggest-head"><span>Produk</span></div>${data.products
              .map(
                (p) =>
                  `<a class="suggest-item" href="/product/${p.id}"><span>${encode(p.name)}</span><small>${money(p.price)}</small></a>`,
              )
              .join("")}</div>`
          : ""
      }
      ${
        data.categories.length
          ? `<div class="suggest-group"><div class="suggest-head"><span>Kategori</span></div>${data.categories
              .map(
                (c) =>
                  `<button type="button" class="suggest-item" data-suggest-cat="${encode(c.name)}"><span>${encode(c.name)}</span><small>${c.count} produk</small></button>`,
              )
              .join("")}</div>`
          : ""
      }
      ${
        data.stores.length
          ? `<div class="suggest-group"><div class="suggest-head"><span>Toko</span></div>${data.stores
              .map(
                (s) =>
                  `<a class="suggest-item" href="/store/${encodeURIComponent(s.name)}"><span>${encode(s.name)}</span>${s.city ? `<small>${encode(s.city)}</small>` : ""}</a>`,
              )
              .join("")}</div>`
          : ""
      }`;
    searchSuggestEl.hidden = false;
  } catch {}
}
searchInputEl?.addEventListener("focus", () => {
  loadSecondaryCss();
  const val = searchInputEl.value.trim();
  if (val.length < 2) renderEmptySuggest();
  else fetchSuggest(val);
});
searchInputEl?.addEventListener("input", () => {
  clearTimeout(suggestTimer);
  const val = searchInputEl.value.trim();
  if (val.length < 2) {
    renderEmptySuggest();
    return;
  }
  suggestTimer = setTimeout(() => fetchSuggest(val), 200);
});
searchSuggestEl?.addEventListener("mousedown", (event) => {
  event.preventDefault();
});
searchSuggestEl?.addEventListener("click", (event) => {
  if (event.target.closest("[data-clear-recent]")) {
    localStorage.removeItem(recentSearchKey);
    renderEmptySuggest();
    return;
  }
  const qBtn = event.target.closest("[data-suggest-q]");
  if (qBtn) {
    searchInputEl.value = qBtn.dataset.suggestQ;
    closeSuggest();
    get("#search-form").requestSubmit();
    return;
  }
  const catBtn = event.target.closest("[data-suggest-cat]");
  if (catBtn) {
    closeSuggest();
    openCategory(catBtn.dataset.suggestCat);
    return;
  }
  if (event.target.closest("a[href]")) closeSuggest();
});
document.addEventListener("click", (event) => {
  if (!event.target.closest("#search-form")) closeSuggest();
});

function openCategory(category) {
  const target =
    category && category !== "Semua"
      ? "/products?category=" + encodeURIComponent(category)
      : "/products";
  if (currentPath() + location.search === target) renderCatalog();
  else navigate(target);
}

function renderSearchActiveChips(params, storeMode) {
  const container = get("#search-active-chips");
  if (!container) return;
  const chips = [];
  if (!storeMode) {
    if (searchFilters.category)
      chips.push(["category", `Kategori: ${searchFilters.category}`]);
    if (searchFilters.minPrice)
      chips.push(["minPrice", `Min: Rp${Number(searchFilters.minPrice).toLocaleString("id-ID")}`]);
    if (searchFilters.maxPrice)
      chips.push(["maxPrice", `Maks: Rp${Number(searchFilters.maxPrice).toLocaleString("id-ID")}`]);
    if (searchFilters.location)
      chips.push(["location", `Lokasi: ${searchFilters.location}`]);
    if (searchFilters.rating)
      chips.push(["rating", `Rating ${searchFilters.rating}+ ★`]);
  } else {
    if (searchFilters.location)
      chips.push(["storeLocation", `Lokasi: ${searchFilters.location}`]);
    if (searchFilters.rating)
      chips.push(["storeRating", `Rating ${searchFilters.rating}+ ★`]);
  }
  container.hidden = !chips.length;
  if (!chips.length) {
    container.innerHTML = "";
    return;
  }
  container.innerHTML =
    chips
      .map(
        ([key, label]) =>
          `<button type="button" class="search-chip" data-clear-filter="${encode(key)}">${encode(label)} <span aria-hidden="true">×</span></button>`,
      )
      .join("") +
    `<button type="button" class="text-action" data-clear-all-filters>Hapus semua</button>`;
}

get("#search-active-chips")?.addEventListener("click", (event) => {
  const chip = event.target.closest("[data-clear-filter]");
  if (chip) {
    const params = new URLSearchParams(location.search);
    params.delete(chip.dataset.clearFilter);
    const target = "/search" + (params.toString() ? "?" + params : "");
    if (!navigate(target, { replace: true })) renderRoute();
    return;
  }
  if (event.target.closest("[data-clear-all-filters]")) {
    get("#search-filter-reset").click();
  }
});

get("#search-mobile-filter-btn")?.addEventListener("click", () => {
  filterPanel.open = !filterPanel.open;
  if (filterPanel.open) filterPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
});

let lastImageSearch = null;

function renderImageSearchBanner() {
  const banner = get("#image-search-banner");
  if (!banner) return;
  const isImageMode =
    currentPath() === "/search" &&
    new URLSearchParams(location.search).get("image") === "1";
  if (!lastImageSearch || !isImageMode) {
    banner.hidden = true;
    banner.innerHTML = "";
    return;
  }
  banner.hidden = false;
  const chips = (lastImageSearch.keywords || [])
    .map(
      (kw) =>
        `<button type="button" class="search-chip" data-img-keyword="${encode(kw)}">${encode(kw)}</button>`,
    )
    .join("");
  banner.innerHTML = `
    <img class="image-search-thumb" src="${lastImageSearch.previewUrl}" alt="Foto pencarian" width="60" height="60" />
    <div class="image-search-banner-body">
      <strong>Hasil pencarian gambar${lastImageSearch.query ? ` · “${encode(lastImageSearch.query)}”` : ""}</strong>
      ${lastImageSearch.fallback ? `<small class="commerce-muted">Tidak ada produk yang persis cocok dengan foto ini. Menampilkan pilihan produk katalog.</small>` : ""}
      ${chips ? `<div class="image-search-chips">${chips}</div>` : ""}
    </div>
    <div class="commerce-actions">
      <button type="button" class="button button-outline button-sm" data-img-retry>Ganti foto</button>
      <button type="button" class="text-action" data-img-clear>Hapus</button>
    </div>`;
}

get("#image-search-banner")?.addEventListener("click", (event) => {
  const kwBtn = event.target.closest("[data-img-keyword]");
  if (kwBtn) {
    const term = kwBtn.dataset.imgKeyword;
    get("#search-input").value = term;
    navigate("/search?q=" + encodeURIComponent(term));
    return;
  }
  if (event.target.closest("[data-img-retry]")) {
    get("#camera-search-btn")?.click();
    return;
  }
  if (event.target.closest("[data-img-clear]")) {
    lastImageSearch = null;
    navigate("/search", { replace: true });
  }
});

(function bindImageSearchModal() {
  const btn = get("#camera-search-btn");
  const modal = get("#image-search-modal");
  const closeBtn = get("#image-search-close");
  const fileInput = get("#image-search-file");
  const camInput = get("#image-search-camera");
  const dropzone = get("#image-search-dropzone");
  const actionsWrap = modal.querySelector(".image-search-actions");
  const hintText = modal.querySelector(".camera-hint-text");
  const previewWrap = get("#image-search-preview-wrap");
  const previewImg = get("#image-search-preview");
  const statusEl = get("#image-search-status");
  const retryBtn = get("#image-search-retry-btn");
  if (!btn || !modal) return;

  const resetPicker = () => {
    if (dropzone) dropzone.hidden = false;
    if (actionsWrap) actionsWrap.hidden = false;
    if (hintText) hintText.hidden = false;
    if (previewWrap) previewWrap.hidden = true;
    if (retryBtn) retryBtn.hidden = true;
    statusEl.textContent = "";
    statusEl.className = "";
  };

  const closeModal = () => {
    modal.hidden = true;
    resetPicker();
  };

  let uploadSeq = 0;
  async function processFile(file) {
    if (!file) return;
    const seq = ++uploadSeq;
    if (file.size > 6 * 1024 * 1024) {
      previewWrap.hidden = false;
      statusEl.className = "field-warning";
      statusEl.textContent = "Ukuran foto maksimal 6 MB.";
      if (retryBtn) retryBtn.hidden = false;
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    if (dropzone) dropzone.hidden = true;
    if (actionsWrap) actionsWrap.hidden = true;
    if (hintText) hintText.hidden = true;
    if (retryBtn) retryBtn.hidden = true;
    previewImg.src = previewUrl;
    previewWrap.hidden = false;
    statusEl.className = "";
    statusEl.textContent = "Mencari produk yang cocok...";
    try {
      const response = await fetch("/api/catalog/image-search?t=" + Date.now(), {
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": file.type || "image/jpeg",
          "X-Image-Hint": encodeURIComponent(file.name || ""),
        },
        body: file,
        signal: AbortSignal.timeout(22000),
      });
      const result = await response.json().catch(() => ({}));
      if (seq !== uploadSeq) return;
      if (!response.ok)
        throw new Error(result.error || "Foto tidak dapat diproses.");
      if (lastImageSearch?.previewUrl) {
        try { URL.revokeObjectURL(lastImageSearch.previewUrl); } catch {}
      }
      lastImageSearch = {
        id: Date.now(),
        previewUrl,
        query: result.query || "Produk serupa",
        keywords: result.keywords || [],
        category: result.category || "",
        fallback: Boolean(result.fallback),
        products: result.products || [],
      };
      query = "";
      activeCategory = "Semua";
      searchType = "products";
      const searchInput = get("#search-input");
      if (searchInput) searchInput.value = "";
      pages.delete(get("#product-grid"));
      closeModal();
      const targetUrl = "/search?image=1&sid=" + lastImageSearch.id;
      navigate(targetUrl, { replace: currentPath() === "/search" });
      renderRoute();
      renderImageSearchBanner();
      renderCatalog();
    } catch (error) {
      if (seq !== uploadSeq) return;
      statusEl.className = "field-warning";
      statusEl.textContent = error.message;
      if (retryBtn) retryBtn.hidden = false;
    }
  }

  btn.addEventListener("click", () => {
    loadSecondaryCss();
    resetPicker();
    modal.hidden = false;
  });
  retryBtn?.addEventListener("click", resetPicker);
  closeBtn?.addEventListener("click", closeModal);
  modal.addEventListener("click", (event) => {
    if (event.target === modal) closeModal();
  });
  fileInput?.addEventListener("change", (event) => {
    const f = event.target.files?.[0];
    event.target.value = "";
    processFile(f);
  });
  camInput?.addEventListener("change", (event) => {
    const f = event.target.files?.[0];
    event.target.value = "";
    processFile(f);
  });
  dropzone?.addEventListener("dragover", (event) => event.preventDefault());
  dropzone?.addEventListener("drop", (event) => {
    event.preventDefault();
    const f = event.dataTransfer?.files?.[0];
    if (f) processFile(f);
  });
})();

get("#search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  closeSuggest();
  query = get("#search-input").value.trim();
  if (!query && currentPath() !== "/search") {
    searchInputEl.focus();
    return;
  }
  if (query) saveRecentSearch(query);
  const params =
    currentPath() === "/search"
      ? new URLSearchParams(location.search)
      : new URLSearchParams();
  if (query) params.set("q", query);
  else params.delete("q");
  if (currentPath() !== "/search") activeCategory = "Semua";
  if (currentPath() === "/search" && searchType === "stores")
    params.set("type", "stores");
  if (query && !params.has("type"))
    api("/merchandising/activity", { kind: "search", term: query }).catch(
      () => {},
    );
  if (!navigate("/search" + (params.size ? "?" + params : ""))) renderRoute();
});
get("#search-filter-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = Object.fromEntries(new FormData(event.currentTarget));
  if (
    form.minPrice &&
    form.maxPrice &&
    Number(form.minPrice) > Number(form.maxPrice)
  ) {
    showToast("Harga maksimum tidak boleh kurang dari harga minimum.");
    return;
  }
  const params = new URLSearchParams(location.search);
  const keys =
    searchType === "stores"
      ? { location: "storeLocation", rating: "storeRating" }
      : {
          category: "category",
          minPrice: "minPrice",
          maxPrice: "maxPrice",
          location: "location",
          rating: "rating",
        };
  for (const [field, key] of Object.entries(keys)) {
    if (form[field]) params.set(key, form[field]);
    else params.delete(key);
  }
  if (compactFilters.matches) filterPanel.open = false;
  const target = "/search" + (params.toString() ? "?" + params : "");
  if (!navigate(target, { replace: true })) renderRoute();
});
get("#search-filter-reset").addEventListener("click", () => {
  const params = new URLSearchParams(location.search);
  const keys =
    searchType === "stores"
      ? ["storeLocation", "storeRating"]
      : ["category", "minPrice", "maxPrice", "location", "rating"];
  for (const key of keys) params.delete(key);
  const target = "/search" + (params.toString() ? "?" + params : "");
  if (!navigate(target, { replace: true })) renderRoute();
});
get("#search-type-tabs").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-search-type]");
  if (!tab) return;
  const params = new URLSearchParams(location.search);
  if (tab.dataset.searchType === "products") params.delete("type");
  else params.set("type", "stores");
  navigate("/search" + (params.toString() ? "?" + params : ""));
});
get("#sort-select").addEventListener("change", () => {
  const sort = get("#sort-select").value;
  if (currentPath() === "/products" || currentPath() === "/search") {
    const params = new URLSearchParams(location.search);
    if (sort === "featured") params.delete("sort");
    else params.set("sort", sort);
    const target = currentPath() + (params.toString() ? "?" + params : "");
    if (!navigate(target, { replace: true })) renderCatalog();
  } else renderCatalog();
});
get("#store-sort-select").addEventListener("change", (event) => {
  const params = new URLSearchParams(location.search);
  if (event.target.value === "name") params.set("storeSort", "name");
  else params.delete("storeSort");
  navigate("/search?" + params, { replace: true });
});
get("#load-more").addEventListener("click", () => renderCatalog(true));
get("#store-load-more").addEventListener("click", () => loadStoreProducts(true));

get("#checkout-selected").addEventListener("click", () =>
  openCheckout(selectedCartGroups(), true),
);
get("#select-all-shops").addEventListener("change", (event) => {
  unselectedItems.clear();
  if (!event.target.checked) {
    for (const key of cart.keys()) unselectedItems.add(key);
  }
  for (const box of document.querySelectorAll("[data-item-check]"))
    box.checked = event.target.checked;
  renderCartSelection();
});
get("#cart-items").addEventListener("change", (event) => {
  const shop = event.target.dataset.shop;
  if (shop) {
    const items = cartGroups().get(shop) || [];
    for (const item of items) {
      if (event.target.checked) unselectedItems.delete(item.key);
      else unselectedItems.add(item.key);
      const box = document.querySelector(
        `[data-item-check="${CSS.escape(item.key)}"]`,
      );
      if (box) box.checked = event.target.checked;
    }
    renderCart();
    return;
  }
  const itemKey = event.target.dataset.itemCheck;
  if (itemKey) {
    if (event.target.checked) unselectedItems.delete(itemKey);
    else unselectedItems.add(itemKey);
    renderCart();
  }
});
get("#cart-items").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const { item, change, remove, clamp, max, moveWish, productId } = button.dataset;
  if (item) {
    const id = item;
    cart.set(id, cart.get(id) + Number(change));
    persistCart();
    const buttons = [...document.querySelectorAll(`[data-item="${id}"]`)];
    (
      buttons.find(
        (control) => control.dataset.change === change && !control.disabled,
      ) ||
      buttons.find((control) => !control.disabled) ||
      get(`[data-remove="${id}"]`)
    )?.focus();
  } else if (clamp) {
    const nextQty = Math.max(1, Math.min(Number(max) || 1, 50));
    cart.set(clamp, nextQty);
    persistCart();
    showToast(`Jumlah disesuaikan menjadi ${nextQty}.`);
  } else if (moveWish) {
    const pid = Number(productId);
    if (pid) updateWishlist(pid, true);
    cart.delete(moveWish);
    unselectedItems.delete(moveWish);
    persistCart();
  } else if (remove) {
    const prevQty = cart.get(remove);
    cart.delete(remove);
    unselectedItems.delete(remove);
    persistCart();
    if (prevQty) {
      showToast("Produk dihapus dari keranjang.", {
        label: "Urungkan",
        onClick: () => {
          cart.set(remove, prevQty);
          persistCart();
        },
      });
    }
  }
});
window.addEventListener("lapak-serba-ada-restore-cart", async ({ detail }) => {
  if (!Array.isArray(detail) || !detail.length) return;
  const ids = detail.map(({ id }) => Number(id)).filter(Boolean);
  for (const { id, variantId, quantity } of detail) {
    const key = lineKey(id, variantId || null);
    cart.set(key, Math.min(50, (cart.get(key) || 0) + (Number(quantity) || 1)));
    unselectedItems.delete(key);
  }
  await hydrateIds(ids, true);
  persistCart();
  showToast("Produk dikembalikan ke keranjang.");
  navigate("/cart");
});

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const { category, add, save, reset, seller } = button.dataset;
  if (category) {
    if (currentPath() === "/" && button.closest("#catalog-tabs")) {
      activeCategory = category;
      renderHomeCategoryTabs();
      renderCatalog();
    } else {
      openCategory(category);
    }
  }
  if (reset !== undefined) resetCatalog();
  if (add) addToCart(Number(add));
  if (save) updateWishlist(Number(save));
  if (seller !== undefined) navigate("/users/store");
});

document.addEventListener("click", (event) => {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  const link = event.target.closest("a[href]");
  if (!link || link.target || link.hasAttribute("download")) return;
  const url = new URL(link.getAttribute("href"), location.href);
  if (
    url.origin !== location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/cdn/")
  )
    return;
  event.preventDefault();
  if (url.pathname === location.pathname && url.search === location.search) {
    if (url.hash) location.hash = url.hash;
    return;
  }
  navigate(url.pathname + url.search + url.hash);
});

const bannerTrack = get("#banner-track");
const bannerDots = Array.from(document.querySelectorAll("[data-banner-dot]"));
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let bannerPaused = false;
function syncBannerDots(index) {
  bannerDots.forEach((dot, i) =>
    dot.setAttribute("aria-selected", String(i === index)),
  );
}
let bannerSlidesHydrated = false;
function hydrateOffscreenBanners() {
  if (bannerSlidesHydrated) return;
  bannerSlidesHydrated = true;
  import("./hero-slides.js")
    .then(({ heroSlides }) => {
      document.querySelectorAll("img[data-hero-slide]").forEach((img) => {
        const slide = heroSlides[img.dataset.heroSlide];
        if (!slide) return;
        img.srcset = slide.srcset;
        img.src = slide.src;
        delete img.dataset.heroSlide;
      });
    })
    .catch(() => {
      bannerSlidesHydrated = false;
    });
}
function scrollBanner(index) {
  hydrateOffscreenBanners();
  const total = bannerTrack.children.length || 1;
  const target = ((index % total) + total) % total;
  bannerTrack.scrollTo({
    left: target * bannerTrack.clientWidth,
    behavior: reduceMotion.matches ? "instant" : "smooth",
  });
  syncBannerDots(target);
}
bannerTrack.addEventListener("scroll", () => {
  if (!bannerTrack.clientWidth) return;
  syncBannerDots(Math.round(bannerTrack.scrollLeft / bannerTrack.clientWidth));
}, { passive: true });
get("#banner-prev")?.addEventListener("click", () => {
  const idx = Math.round(bannerTrack.scrollLeft / (bannerTrack.clientWidth || 1));
  scrollBanner(idx - 1);
});
get("#banner-next")?.addEventListener("click", () => {
  const idx = Math.round(bannerTrack.scrollLeft / (bannerTrack.clientWidth || 1));
  scrollBanner(idx + 1);
});
bannerDots.forEach((dot) =>
  dot.addEventListener("click", () => scrollBanner(Number(dot.dataset.bannerDot))),
);
const homeBanner = get("#home-banner");
homeBanner?.addEventListener("mouseenter", () => { bannerPaused = true; });
homeBanner?.addEventListener("mouseleave", () => { bannerPaused = false; });
homeBanner?.addEventListener("focusin", () => { bannerPaused = true; });
homeBanner?.addEventListener("focusout", () => { bannerPaused = false; });
homeBanner?.addEventListener("pointerdown", () => { bannerPaused = true; hydrateOffscreenBanners(); });
homeBanner?.addEventListener("pointerup", () => { bannerPaused = false; });
setTimeout(hydrateOffscreenBanners, 4200);
setInterval(() => {
  if (
    bannerPaused ||
    reduceMotion.matches ||
    document.hidden ||
    !bannerTrack.clientWidth
  )
    return;
  scrollBanner(
    (Math.round(bannerTrack.scrollLeft / bannerTrack.clientWidth) + 1) %
      bannerTrack.children.length,
  );
}, 5500);

window.addEventListener("popstate", renderRoute);
window.addEventListener("lapak-serba-ada-navigate", renderRoute);
window.addEventListener("lapak-serba-ada-recommendations-reset", () =>
  pages.delete(get("#product-grid")),
);
let sessionLoaded = false;
let notifBadgeInFlight = false;
function refreshNotificationBadge() {
  const wrap = get("#header-notif-wrap");
  const bell = get("#header-notifications");
  const badge = get("#notif-count");
  if (!bell || !badge) return;
  if (!currentSessionUser) {
    if (wrap) wrap.hidden = true;
    bell.hidden = true;
    badge.hidden = true;
    notifPopoverCache = { at: 0, items: null };
    renderedNotifSig = "";
    return;
  }
  if (wrap) wrap.hidden = false;
  bell.hidden = false;
  if (notifBadgeInFlight) return;
  notifBadgeInFlight = true;
  api("/notifications")
    .then(({ unreadCount, notifications }) => {
      badge.textContent = unreadCount > 99 ? "99+" : unreadCount;
      badge.hidden = !unreadCount;
      notifPopoverCache = { at: Date.now(), items: notifications || [] };
      if (wrap?.classList.contains("is-open")) {
        renderMiniNotif(notifPopoverCache.items);
      }
    })
    .catch(() => {})
    .finally(() => {
      notifBadgeInFlight = false;
    });
}
function renderHeaderAccount(user) {
  const prevUser = currentSessionUser;
  currentSessionUser = user || null;
  sessionLoaded = true;
  for (const link of document.querySelectorAll("[data-guest]"))
    link.hidden = Boolean(user);
  get("#header-account").hidden = !user;
  if (user)
    get("#header-account span:last-child").textContent =
      user.name.split(/\s+/)[0] || "Akun saya";
  refreshNotificationBadge();
  if (user && !prevUser) {
    syncCartToServer(true);
    syncWishlistToServer(true);
  } else if (!user && prevUser) {
    cart.clear();
    wishlist.clear();
    unselectedItems.clear();
    localStorage.removeItem(cartKey);
    localStorage.removeItem(wishlistKey);
    localStorage.removeItem(checkoutKey);
    sessionStorage.removeItem(checkoutKey);
    renderCart();
    renderWishlist();
  }
}
window.addEventListener("lapak-serba-ada-notifications-updated", refreshNotificationBadge);
let headerSessionChanged = false;
window.addEventListener("lapak-serba-ada-session", ({ detail }) => {
  headerSessionChanged = true;
  renderHeaderAccount(detail);
  pages.delete(get("#product-grid"));
  if (currentPath() === "/") renderCatalog();
});
window.addEventListener("lapak-serba-ada-unauthorized", () => {
  headerSessionChanged = true;
  renderHeaderAccount(null);
});
const bootSessionPromise = api("/auth/session");
window.__lsaBootSession = bootSessionPromise;
bootSessionPromise
  .catch(() => ({ user: null }))
  .then(({ user }) => {
    if (!headerSessionChanged) renderHeaderAccount(user);
  });
renderRoute();
if (currentPath() === "/cart" || currentPath() === "/wishlist") {
  renderWishlist();
  renderCart();
} else {
  const wBadge = get("#wishlist-count");
  if (wBadge) {
    wBadge.textContent = wishlist.size > 99 ? "99+" : wishlist.size;
    wBadge.hidden = wishlist.size === 0;
  }
  const cCount = [...cart.values()].reduce((sum, quantity) => sum + quantity, 0);
  const cBadge = get("#cart-count");
  if (cBadge) {
    cBadge.textContent = cCount > 99 ? "99+" : cCount;
    cBadge.hidden = cCount === 0;
  }
}
