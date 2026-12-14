export const formatMoney = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
}).format;

export function html(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
}

export function selectedItem(product, variantId = null) {
  const variant = product.variants?.find(({ id }) => id === variantId);
  const unavailable = product.axes?.length ? !variant : Boolean(variantId);
  const offer = product.offers?.find(
    (offer) =>
      offer.variantId === variantId &&
      offer.remaining > 0 &&
      new Date(offer.endsAt).getTime() > Date.now(),
  );
  return {
    id: product.id,
    variantId,
    name: product.name,
    variant: variant?.options.join(" / ") || null,
    price: offer?.price ?? variant?.price ?? product.price,
    regularPrice: variant?.price ?? product.price,
    stock: unavailable
      ? 0
      : Math.min(
          offer?.remaining ?? Infinity,
          variant?.stock ?? product.stock ?? 0,
        ),
    photoId: variant?.photoId,
    unavailable,
    offer,
  };
}

const cdnOrigin = (import.meta.env?.VITE_CDN_ORIGIN || "").replace(/\/+$/, "");

export function catalogPhoto(id, photoId, width = 800) {
  return photoId
    ? `${cdnOrigin}/cdn/img/g/${id}/${photoId}-${width || 0}.webp`
    : `${cdnOrigin}/cdn/img/p/${id}-${width || 800}.webp`;
}

export function renderProductView(root, product, actions = {}) {
  const photos = product.photoIds?.length ? product.photoIds : [null];
  const photoUrl =
    actions.photoUrl || ((id, width) => catalogPhoto(product.id, id, width));
  const axes = product.axes || [];
  const variants = product.variants || [];
  const activeOffers = (product.offers || []).filter(
    (o) => o.remaining > 0 && new Date(o.endsAt).getTime() > Date.now(),
  );
  const initialVariant =
    variants.find(({ id }) => id === actions.initialVariant) ||
    (variants.filter((v) => v.stock > 0).length === 1
      ? variants.find((v) => v.stock > 0)
      : null);
  let choices = initialVariant?.options.slice() || [];
  let displayedPhoto = initialVariant?.photoId || photos[0];
  let quantity = 1;

  const thumbnail = (photo, id) =>
    `<button type="button" data-photo="${id}" aria-label="Lihat foto ${id + 1}" aria-pressed="false"><img src="${html(photoUrl(photo, 160))}" alt="" width="64" height="64" loading="lazy"></button>`;

  const storeInitial = (product.shop || "T").trim().slice(0, 1).toUpperCase();
  const storeMeta = [
    product.storeCity,
    product.storeRating ? `${product.storeRating} ★` : "",
    product.storeProductCount ? `${product.storeProductCount} produk` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const vouchersMarkup =
    !actions.preview && product.vouchers?.length
      ? `<div class="detail-vouchers">
          <span class="detail-vouchers-label">Voucher tersedia</span>
          <div class="voucher-strip">${product.vouchers
            .map(
              (v) =>
                `<button type="button" class="voucher-pill" data-copy-voucher="${html(v.code)}" title="Klik untuk salin kode">
                  <strong>${html(v.code)}</strong>
                  <span>${v.kind === "fixed" ? `Potongan ${formatMoney(v.value)}` : `Diskon ${v.value}%`}${v.minimum ? ` · Min. ${formatMoney(v.minimum)}` : ""}</span>
                </button>`,
            )
            .join("")}</div>
        </div>`
      : "";

  const shippingMarkup = !actions.preview
    ? `<div class="detail-shipping">
        <span>${product.storeCity ? `Dikirim dari <strong>${html(product.storeCity)}</strong>` : "Pengiriman toko lokal"}</span>
        ${product.weightGrams ? `<span>· Berat ${product.weightGrams >= 1000 ? `${(product.weightGrams / 1000).toFixed(1)} kg` : `${product.weightGrams} g`}</span>` : ""}
      </div>`
    : "";

  root.innerHTML = `
    <div class="detail-grid product-presentation">
      <div class="product-gallery">
        <div class="detail-image">
          <button type="button" class="gallery-zoom-trigger" data-open-lightbox aria-label="Perbesar foto produk">
            <img data-main-photo alt="${html(product.name)}" width="800" height="800" decoding="async" fetchpriority="high">
          </button>
          ${photos.length > 1 ? `<button type="button" class="gallery-nav gallery-prev" data-photo-step="-1" aria-label="Foto sebelumnya">&#8249;</button><button type="button" class="gallery-nav gallery-next" data-photo-step="1" aria-label="Foto berikutnya">&#8250;</button><span class="gallery-counter" data-photo-counter>1 / ${photos.length}</span>` : ""}
        </div>
        ${photos.length > 1 ? `<div class="gallery-thumbs" aria-label="Galeri foto">${photos.map(thumbnail).join("")}</div>` : ""}
      </div>
      <div class="detail-info">
        ${actions.preview ? `<p class="detail-category">${html(product.category)}</p>` : ""}
        <div class="detail-title-row">
          ${actions.preview ? `<h2>${html(product.name || "Nama produk")}</h2>` : `<h1 id="product-title">${html(product.name)}</h1>`}
          ${actions.preview ? "" : `<button type="button" class="icon-button detail-share-btn" data-share aria-label="Bagikan produk"><span class="icon icon-share" aria-hidden="true"></span></button>`}
        </div>
        ${actions.preview ? "" : `<p class="detail-meta"><span class="icon icon-star star" aria-hidden="true"></span> ${html(product.rating)} · ${html(product.sold)} terjual</p>`}
        <div class="detail-flash-banner" data-flash-banner hidden></div>
        <div class="price detail-price" data-detail-price></div>
        ${vouchersMarkup}
        <div class="detail-axes" data-product-axes></div>
        ${shippingMarkup}
        ${
          product.shop
            ? `<div class="detail-store">
                <span class="store-avatar small" aria-hidden="true">${
                  product.storeAvatarId
                    ? `<img src="/cdn/img/s/${encodeURIComponent(product.storeAvatarId)}.webp" alt="" width="40" height="40" loading="lazy" decoding="async" />`
                    : html(storeInitial)
                }</span>
                <div class="detail-store-info">
                  <strong>${html(product.shop)}</strong>
                  ${storeMeta ? `<small>${html(storeMeta)}</small>` : ""}
                </div>
                ${
      actions.preview
        ? ""
        : `<div class="store-card-actions">
            <a class="button button-outline store-visit-btn" href="/store/${encodeURIComponent(product.shop)}">Lihat toko</a>
            ${product.isOwner ? "" : `<a class="button button-primary store-visit-btn" href="/chat?store=${encodeURIComponent(product.shop)}&product=${product.id}">Chat penjual</a>`}
          </div>`
    }
              </div>`
            : ""
        }
        <div class="detail-description"><h2>Detail produk</h2><p>${html(product.description)}</p>${actions.preview ? "" : `<a class="text-action" href="/product/${product.id}#ulasan">Lihat ulasan</a>`}</div>
      </div>
      <div class="purchase-card">
        <h2>Atur jumlah</h2>
        <div class="quantity-row"><div class="quantity">
          <button type="button" data-quantity="-1" aria-label="Kurangi jumlah"><span class="icon icon-minus" aria-hidden="true"></span></button>
          <output data-quantity-value aria-live="polite">1</output>
          <button type="button" data-quantity="1" aria-label="Tambah jumlah"><span class="icon icon-plus" aria-hidden="true"></span></button>
        </div><span data-detail-stock></span></div>
        <div class="subtotal"><span>Subtotal</span><strong data-detail-total></strong></div>
        <button class="button button-primary" data-purchase="add" type="button">Tambah ke keranjang</button>
        <button class="button button-outline" data-purchase="buy" type="button">Beli langsung</button>
        ${actions.wishlist || ""}
        ${actions.affiliate ? `<button class="text-action detail-affiliate-btn" data-affiliate type="button"><span class="icon icon-share" aria-hidden="true"></span> Bagikan &amp; dapat komisi 3%</button>` : ""}
        <div class="affiliate-inline-box" data-affiliate-box hidden></div>
      </div>
    </div>
    ${
      actions.preview
        ? ""
        : `<div class="pdp-mobile-bar" data-pdp-mobile-bar>
            ${actions.mobileWishlist || ""}
            <button class="button button-outline" data-purchase="buy" type="button">Beli langsung</button>
            <button class="button button-primary" data-purchase="add" type="button">+ Keranjang</button>
          </div>`
    }
    <div class="lightbox-backdrop" data-lightbox hidden role="dialog" aria-modal="true" aria-label="Foto produk">
      <button type="button" class="lightbox-close" data-close-lightbox aria-label="Tutup">&times;</button>
      ${photos.length > 1 ? `<button type="button" class="lightbox-nav lightbox-prev" data-photo-step="-1" aria-label="Foto sebelumnya">&#8249;</button>` : ""}
      <img data-lightbox-img alt="${html(product.name)}" />
      ${photos.length > 1 ? `<button type="button" class="lightbox-nav lightbox-next" data-photo-step="1" aria-label="Foto berikutnya">&#8250;</button>` : ""}
    </div>`;

  const get = (selector) => root.querySelector(selector);
  const variant = () =>
    variants.find((row) =>
      row.options.every((option, index) => option === choices[index]),
    );
  const sku = () => selectedItem(product, variant()?.id || null);

  function optionHasStock(axisIndex, optionValue) {
    return variants.some(
      (row) =>
        row.stock > 0 &&
        row.options[axisIndex] === optionValue &&
        choices.every(
          (chosen, idx) =>
            idx === axisIndex || !chosen || row.options[idx] === chosen,
        ),
    );
  }

  function optionHasFlash(axisIndex, optionValue) {
    if (!activeOffers.length) return false;
    const flashVariantIds = new Set(activeOffers.map((o) => o.variantId));
    return variants.some(
      (row) =>
        row.stock > 0 &&
        row.options[axisIndex] === optionValue &&
        flashVariantIds.has(row.id),
    );
  }

  function updatePhoto(id) {
    displayedPhoto = photos.includes(id) ? id : photos[0];
    const index = Math.max(0, photos.indexOf(displayedPhoto));
    const main = get("[data-main-photo]");
    const url = photoUrl(displayedPhoto, 800);
    if (url) main.src = url;
    else main.removeAttribute("src");
    main.hidden = !url;
    const lbImg = get("[data-lightbox-img]");
    if (lbImg && url) lbImg.src = photoUrl(displayedPhoto, 0) || url;
    const counter = get("[data-photo-counter]");
    if (counter) counter.textContent = `${index + 1} / ${photos.length}`;
    root.querySelectorAll("[data-photo]").forEach((button) => {
      button.setAttribute(
        "aria-pressed",
        String(photos[Number(button.dataset.photo)] === displayedPhoto),
      );
    });
  }

  function renderAxes() {
    if (!axes.length) return;
    get("[data-product-axes]").innerHTML = axes
      .map((axis, index) => {
        const options = [
          ...new Set(variants.map((row) => row.options[index])),
        ].filter(Boolean);
        return `<div class="detail-option" role="radiogroup" aria-label="${html(axis || "Variasi")}">
          <span class="detail-option-label">${html(axis || "Variasi")}${choices[index] ? `: <strong>${html(choices[index])}</strong>` : ""}</span>
          <div class="variant-chips">${options
            .map((option) => {
              const selected = choices[index] === option;
              const available = optionHasStock(index, option);
              const hasFlash = optionHasFlash(index, option);
              return `<button type="button" class="variant-chip${available ? "" : " is-empty"}" role="radio" aria-checked="${selected}" data-axis="${index}" data-option="${html(option)}">${html(option)}${hasFlash ? '<span class="variant-flash-dot" title="Flash Sale">Promo</span>' : ""}</button>`;
            })
            .join("")}</div>
        </div>`;
      })
      .join("");
  }

  function updateSku() {
    const item = sku();
    quantity = Math.min(quantity, Math.max(1, item.stock), 50);

    let priceHtml = "";
    if (item.unavailable && variants.length) {
      const prices = variants.map((v) => {
        const offer = activeOffers.find((o) => o.variantId === v.id);
        return offer ? offer.price : v.price;
      });
      const minP = Math.min(...prices);
      const maxP = Math.max(...prices);
      priceHtml =
        minP === maxP
          ? `<strong>${formatMoney(minP)}</strong>`
          : `<strong>${formatMoney(minP)} – ${formatMoney(maxP)}</strong>`;
      if (activeOffers.length) {
        priceHtml += `<span class="product-flash-label">Promo Flash Sale tersedia</span>`;
      }
    } else {
      const price = item.price ? formatMoney(item.price) : "Harga belum diisi";
      const oldPrice = item.offer
        ? item.regularPrice
        : !axes.length
          ? product.oldPrice
          : null;
      const discountPct =
        oldPrice && item.price && oldPrice > item.price
          ? Math.round((1 - item.price / oldPrice) * 100)
          : 0;
      priceHtml = `<strong>${price}</strong>${
        discountPct > 0
          ? `<span class="price-original"><span class="discount">-${discountPct}%</span><del>${formatMoney(oldPrice)}</del></span>`
          : ""
      }`;
    }
    get("[data-detail-price]").innerHTML = priceHtml;

    const flashBanner = get("[data-flash-banner]");
    if (item.offer) {
      const quota = Math.max(1, Number(item.offer.quota || item.offer.remaining));
      const remaining = Math.max(0, Number(item.offer.remaining));
      const pct = Math.min(100, Math.max(8, Math.round(((quota - remaining) / quota) * 100)));
      const discountPct = Math.round((1 - item.offer.price / item.offer.regularPrice) * 100);
      flashBanner.hidden = false;
      flashBanner.innerHTML = `
        <div class="detail-flash-head">
          <strong>Flash Sale -${discountPct}%</strong>
          <span class="detail-flash-timer">Berakhir dalam <time data-countdown="${html(item.offer.endsAt)}" datetime="${html(item.offer.endsAt)}"></time></span>
        </div>
        <progress class="flash-quota-progress" value="${pct}" max="100" aria-label="Kuota terjual ${pct}%"></progress>
        <small>Tersisa ${remaining} dari ${quota} unit promo</small>`;
    } else {
      flashBanner.hidden = true;
      flashBanner.innerHTML = "";
    }

    get("[data-detail-stock]").textContent = item.unavailable
      ? "Pilih variasi"
      : item.stock > 0
        ? `Stok ${item.stock}`
        : "Stok habis";
    get("[data-quantity-value]").value = quantity;
    get('[data-quantity="-1"]').disabled = quantity <= 1;
    get('[data-quantity="1"]').disabled =
      quantity >= Math.min(Math.max(1, item.stock), 50);
    get("[data-detail-total]").textContent =
      item.unavailable || !item.price
        ? "Pilih variasi"
        : formatMoney(item.price * quantity);
    root.querySelectorAll("[data-purchase]").forEach((button) => {
      button.disabled = Boolean(actions.preview || (!item.unavailable && !item.stock));
    });
  }

  get("[data-product-axes]").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-axis]");
    if (!chip) return;
    const index = Number(chip.dataset.axis);
    const val = chip.dataset.option;
    choices[index] = choices[index] === val ? "" : val;
    renderAxes();
    const chosen = variant();
    if (chosen) {
      updatePhoto(chosen.photoId || photos[0]);
      if (!actions.preview) {
        const url = new URL(location.href);
        url.searchParams.set("variant", chosen.id);
        history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
    } else if (choices[index]) {
      const partial = variants.find(
        (row) => row.options[index] === choices[index] && row.photoId,
      );
      if (partial?.photoId) updatePhoto(partial.photoId);
    }
    get("[data-product-axes]").classList.remove("is-attention");
    updateSku();
  });

  root.querySelectorAll("[data-photo]").forEach((button) => {
    button.addEventListener("click", () =>
      updatePhoto(photos[Number(button.dataset.photo)]),
    );
  });
  root.querySelectorAll("[data-photo-step]").forEach((button) => {
    button.addEventListener("click", () => {
      const step = Number(button.dataset.photoStep);
      const currentIdx = Math.max(0, photos.indexOf(displayedPhoto));
      const nextIdx = (currentIdx + step + photos.length) % photos.length;
      updatePhoto(photos[nextIdx]);
    });
  });

  const lightbox = get("[data-lightbox]");
  get("[data-open-lightbox]")?.addEventListener("click", () => {
    if (!lightbox) return;
    lightbox.hidden = false;
  });
  get("[data-close-lightbox]")?.addEventListener("click", () => {
    if (lightbox) lightbox.hidden = true;
  });
  lightbox?.addEventListener("click", (event) => {
    if (event.target === lightbox) lightbox.hidden = true;
  });

  root.querySelectorAll("[data-copy-voucher]").forEach((btn) => {
    btn.addEventListener("click", () => {
      actions.copyVoucher?.(btn.dataset.copyVoucher);
    });
  });
  get("[data-share]")?.addEventListener("click", () => actions.share?.());

  root.querySelectorAll("[data-quantity]").forEach((button) => {
    button.addEventListener("click", () => {
      quantity += Number(button.dataset.quantity);
      updateSku();
    });
  });

  function guardPurchase(callback) {
    const item = sku();
    if (item.unavailable) {
      const axesBox = get("[data-product-axes]");
      axesBox?.classList.add("is-attention");
      axesBox?.scrollIntoView({ behavior: "smooth", block: "center" });
      actions.onNeedVariant?.();
      return;
    }
    if (!item.stock) return;
    callback?.(item, quantity);
  }
  root.querySelectorAll('[data-purchase="add"]').forEach((btn) =>
    btn.addEventListener("click", () => guardPurchase(actions.add)),
  );
  root.querySelectorAll('[data-purchase="buy"]').forEach((btn) =>
    btn.addEventListener("click", () => guardPurchase(actions.buy)),
  );
  get("[data-affiliate]")?.addEventListener("click", () =>
    actions.affiliate?.(get("[data-affiliate-box]")),
  );

  renderAxes();
  updatePhoto(displayedPhoto);
  updateSku();
}
