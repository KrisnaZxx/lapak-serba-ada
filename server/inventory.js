import { query } from "./db.js";
import { currentFlashSlot, currentOffers, dailyFlashPrice } from "./merchandising.js";
import { uuid } from "./products.js";
import { fail } from "./security.js";

export function basket(items) {
  if (!Array.isArray(items) || !items.length || items.length > 25)
    fail(400, "Keranjang tidak valid.");
  const seen = new Set();
  return items.map((item) => {
    const variantId = item?.variantId ?? null;
    const id = item?.id;
    const quantity = item?.quantity;
    const key = id + ":" + (variantId || "");
    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      id > 2147483647 ||
      (variantId !== null &&
        (typeof variantId !== "string" || !uuid.test(variantId))) ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 50 ||
      seen.has(key.toLowerCase())
    )
      fail(400, "Produk, variasi, atau jumlah tidak valid.");
    seen.add(key.toLowerCase());
    return { id, variantId: variantId?.toLowerCase() || null, quantity };
  });
}

export async function quoteItems(items) {
  const ids = [...new Set(items.map(({ id }) => id))];
  const [{ rows: products }, { rows: variants }, offers] = await Promise.all([
    query(
      `SELECT p.id,p.owner,p.name,p.price,p.stock,p.weight_grams,p.variant_axes,s.sender
      FROM lapakserbada.products p JOIN lapakserbada.stores s ON p.owner=s.owner
      WHERE p.id=ANY($1::int[]) AND p.active AND s.status='approved'`,
      [ids],
    ),
    query(
      `SELECT id,product_id,options,price,stock,weight_grams FROM lapakserbada.product_variants
      WHERE id=ANY($1::uuid[]) AND active`,
      [items.map(({ variantId }) => variantId).filter(Boolean)],
    ),
    currentOffers(ids),
  ]);
  const seller = products[0];
  if (ids.length !== products.length)
    fail(409, "Salah satu produk sudah tidak tersedia.");
  if (
    !seller.sender ||
    products.some((product) => product.owner !== seller.owner)
  )
    fail(
      409,
      "Toko belum menyiapkan alamat asal atau produk berasal dari toko berbeda.",
    );
  const selected = items.map(({ id, variantId, quantity }) => {
    const product = products.find((row) => row.id === id);
    const variant = variants.find(
      (row) => row.id === variantId && row.product_id === id,
    );
    if (product.variant_axes.length ? !variant : variantId !== null)
      fail(409, "Pilih variasi produk yang tersedia.");
    const unit = variant || product;
    if (quantity > unit.stock) fail(409, "Stok produk berubah.");
    if (!unit.weight_grams) fail(409, "Toko belum mengisi berat produk.");
    const offer = offers.find(
      (row) => row.productId === id && row.variantId === variantId,
    );
    if (offer && quantity > offer.remaining)
      fail(409, "Jumlah melebihi kuota Flash Sale yang tersisa.");
    return {
      id,
      variantId,
      quantity,
      name: product.name,
      variant: variant?.options.join(" / ") || null,
      price: offer?.price ?? unit.price,
      regularPrice: unit.price,
      weight: unit.weight_grams,
      flashId: offer?.id || null,
    };
  });
  return { seller, items: selected };
}

export async function reserveStock(client, items) {
  for (const item of [...items].sort((a, b) => a.id - b.id)) {
    const {
      rows: [product],
    } = await client.query(
      `SELECT price,stock,weight_grams,variant_axes FROM lapakserbada.products WHERE id=$1 AND owner=$2 AND active FOR UPDATE`,
      [item.id, item.seller],
    );
    const variantId = item.variantId || null;
    if (!product || Boolean(product.variant_axes.length) !== Boolean(variantId))
      fail(409, "Produk atau variasi berubah. Muat ulang checkout.");
    const regularPrice = item.regularPrice ?? item.price;
    if (variantId) {
      const changed = await client.query(
        `UPDATE lapakserbada.product_variants SET stock=stock-$3 WHERE id=$1 AND product_id=$2 AND active
        AND stock>=$3 AND price=$4 AND weight_grams=$5`,
        [variantId, item.id, item.quantity, regularPrice, item.weight],
      );
      if (!changed.rowCount)
        fail(409, "Harga atau stok variasi berubah. Muat ulang checkout.");
    } else if (
      product.price !== regularPrice ||
      product.weight_grams !== item.weight ||
      product.stock < item.quantity
    ) {
      fail(409, "Harga atau stok berubah. Muat ulang checkout.");
    }
    if (item.flashId) {
      if (typeof item.flashId === "string" && uuid.test(item.flashId)) {
        const reserved = await client.query(
          `UPDATE lapakserbada.flash_sales SET reserved=reserved+$2 WHERE id=$1 AND product_id=$3
          AND variant_id IS NOT DISTINCT FROM $4::uuid AND price=$5 AND status='approved'
          AND starts_at<=now() AND ends_at>now() AND reserved+$2<=quota`,
          [item.flashId, item.quantity, item.id, variantId, item.price],
        );
        if (!reserved.rowCount)
          fail(409, "Harga atau kuota Flash Sale berubah. Muat ulang checkout.");
      } else if (
        typeof item.flashId === "string" &&
        item.flashId === `daily-${currentFlashSlot().slotIndex}-${item.id}` &&
        !variantId
      ) {
        const {
          rows: [daily],
        } = await client.query(
          `SELECT p.price, p.stock, p.flash_sale_discount_pct AS "discountPct"
          FROM lapakserbada.products p
          JOIN lapakserbada.stores s ON s.owner=p.owner
          WHERE p.id=$1 AND p.owner=$2 AND p.active AND p.stock>=$3
            AND COALESCE(cardinality(p.variant_axes),0)=0
            AND s.status='approved' AND s.flash_sale_enabled=true
            AND p.flash_sale_opt_in=true AND NOT s.holiday_mode`,
          [item.id, item.seller, item.quantity],
        );
        const promoPrice = daily
          ? dailyFlashPrice(daily.price, daily.discountPct)
          : null;
        const quota = daily ? Math.min(Number(daily.stock), 20) : 0;
        if (!daily || promoPrice !== item.price || item.quantity > quota)
          fail(409, "Harga atau kuota Flash Sale berubah. Muat ulang checkout.");
      } else {
        fail(409, "Harga atau kuota Flash Sale berubah. Muat ulang checkout.");
      }
    }
    await client.query(
      "UPDATE lapakserbada.products SET stock=stock-$2,inventory_version=inventory_version+1 WHERE id=$1",
      [item.id, item.quantity],
    );
  }
}

export async function closeStock(client, items, paid) {
  for (const item of [...items].sort((a, b) => a.id - b.id)) {
    if (paid) {
      await client.query(
        "UPDATE lapakserbada.products SET sold=sold+$2 WHERE id=$1",
        [item.id, item.quantity],
      );
      continue;
    }
    await client.query(
      "SELECT id FROM lapakserbada.products WHERE id=$1 FOR UPDATE",
      [item.id],
    );
    let visibleStock = item.quantity;
    if (item.variantId) {
      const {
        rows: [variant],
      } = await client.query(
        `UPDATE lapakserbada.product_variants SET stock=stock+$2 WHERE id=$1 RETURNING active`,
        [item.variantId, item.quantity],
      );
      visibleStock = variant?.active ? item.quantity : 0;
    }
    if (typeof item.flashId === "string" && uuid.test(item.flashId))
      await client.query(
        "UPDATE lapakserbada.flash_sales SET reserved=reserved-$2 WHERE id=$1",
        [item.flashId, item.quantity],
      );
    await client.query(
      "UPDATE lapakserbada.products SET stock=stock+$2,inventory_version=inventory_version+1 WHERE id=$1",
      [item.id, visibleStock],
    );
  }
}
