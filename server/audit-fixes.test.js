import assert from "node:assert/strict";
import { test } from "node:test";
import { transfer } from "./wallet.js";
import { normalizeCategory } from "./categories.js";
import { navigate } from "../router.js";
import { searchRegions } from "./regions.js";
import { calculateVoucher } from "./vouchers.js";
import { closeStock, reserveStock } from "./inventory.js";
import { currentFlashSlot, dailyFlashPrice } from "./merchandising.js";

test("normalizeCategory collapses whitespace and rejects reserved or malformed names", () => {
  assert.equal(normalizeCategory("  Tas  &   Aksesori "), "Tas & Aksesori");
  assert.equal(normalizeCategory("Kamera/Foto-1"), "Kamera/Foto-1");
  assert.equal(normalizeCategory("Semua"), "");
  assert.equal(normalizeCategory("ab"), "");
  assert.equal(normalizeCategory("a".repeat(36)), "");
  assert.equal(normalizeCategory("<script>"), "");
});

test("supplemental refund transfer uses distinct event_key suffix", () => {
  const first = transfer("external_refund", "ord-1", "order:ord-1", "midtrans", 20000, "");
  const second = transfer(
    "external_refund",
    "ord-1",
    "order:ord-1",
    "midtrans",
    80000,
    "supplemental:100000",
  );
  assert.equal(first.event, "external_refund:ord-1");
  assert.equal(second.event, "external_refund:ord-1:supplemental:100000");
  assert.notEqual(first.event, second.event);
});

test("router.navigate rejects malformed or cross-origin URLs without throwing", () => {
  const dispatched = [];
  let currentUrl = "https://example.test/users/login";
  globalThis.location = new URL(currentUrl);
  globalThis.history = {
    pushState(_s, _t, next) {
      currentUrl = new URL(next, "https://example.test").href;
      globalThis.location = new URL(currentUrl);
    },
    replaceState(_s, _t, next) {
      currentUrl = new URL(next, "https://example.test").href;
      globalThis.location = new URL(currentUrl);
    },
  };
  globalThis.window = {
    dispatchEvent(event) {
      dispatched.push(event.type);
    },
  };

  assert.equal(navigate("/\\"), false);
  assert.equal(navigate("/\\evil.test/steal"), false);
  assert.equal(navigate("https://evil.test/steal"), false);
  assert.equal(navigate("/\\[::1"), false);
  assert.equal(dispatched.length, 0);

  assert.equal(navigate("/users/profile", { replace: true }), true);
  assert.equal(globalThis.location.pathname, "/users/profile");
  assert.equal(dispatched.length, 1);
});


test("searchRegions finds Indonesian subdistricts by name or zipcode", () => {
  assert.deepEqual(searchRegions("a"), []);
  const byZip = searchRegions("10110", 5);
  assert.ok(byZip.length > 0);
  assert.ok(byZip.every((r) => /^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(r.code)));
  const byName = searchRegions("gambir jakarta", 5);
  assert.ok(byName.some((r) => r.label.toLowerCase().includes("gambir")));
});

test("calculateVoucher returns specific shortfall and flash sale exclusion errors", async () => {
  const mockClient = {
    async query(sql) {
      if (sql.includes("FROM lapakserbada.vouchers")) {
        return {
          rows: [
            {
              id: "v-1",
              code: "HEMAT50",
              owner: null,
              kind: "fixed",
              value: 10000,
              minimum: 100000,
              max_discount: null,
              quota: 10,
              per_customer: 2,
              category: null,
              product_id: null,
            },
          ],
        };
      }
      if (sql.includes("FROM lapakserbada.payments")) {
        return { rows: [{ total: 0, personal: 0 }] };
      }
      return { rows: [] };
    },
  };
  await assert.rejects(
    () =>
      calculateVoucher(mockClient, "HEMAT50", "cust-1", [
        {
          id: "q-1",
          seller: "s-1",
          items: [{ id: 1, price: 60000, quantity: 1, flashId: null }],
        },
      ]),
    /Minimal belanja.*tambah/i,
  );
  await assert.rejects(
    () =>
      calculateVoucher(mockClient, "HEMAT50", "cust-1", [
        {
          id: "q-1",
          seller: "s-1",
          items: [{ id: 1, price: 120000, quantity: 1, flashId: "fs-1" }],
        },
      ]),
    /Flash Sale/i,
  );
});

test("reserveStock and closeStock support synthetic daily flash sale IDs without querying flash_sales UUID", async () => {
  const slot = currentFlashSlot();
  const promoPrice = dailyFlashPrice(167000, 30);
  const queries = [];
  const mockClient = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes("FROM lapakserbada.flash_sales") || sql.includes("UPDATE lapakserbada.flash_sales")) {
        throw new Error("22P02: should not query flash_sales UUID table for daily-* flashId");
      }
      if (sql.includes("FOR UPDATE") && sql.includes("weight_grams")) {
        return {
          rows: [{ price: 167000, stock: 12, weight_grams: 301, variant_axes: [] }],
        };
      }
      if (sql.includes("flash_sale_discount_pct")) {
        return {
          rows: [{ price: 167000, stock: 12, discountPct: 30 }],
        };
      }
      return { rows: [], rowCount: 1 };
    },
  };

  const item = {
    id: 395,
    seller: "00000000-0000-4000-8000-000000000001",
    variantId: null,
    quantity: 1,
    price: promoPrice,
    regularPrice: 167000,
    weight: 301,
    flashId: `daily-${slot.slotIndex}-395`,
  };

  await reserveStock(mockClient, [item]);
  await closeStock(mockClient, [item], false);

  assert.ok(queries.some((q) => q.sql.includes("flash_sale_discount_pct")));
  assert.ok(queries.some((q) => q.sql.includes("SET stock=stock+$2")));

  await assert.rejects(
    () =>
      reserveStock(mockClient, [
        { ...item, flashId: `daily-${slot.slotIndex - 1}-395` },
      ]),
    /Flash Sale berubah/i,
  );
});
