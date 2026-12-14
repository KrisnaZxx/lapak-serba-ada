import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateVoucher } from "./vouchers.js";

test("voucher toko dan kategori hanya memotong barang yang dicakup", async () => {
  const groups = [
    {
      id: "a",
      seller: "toko-a",
      items: [
        { id: 1, price: 10000, quantity: 2 },
        { id: 2, price: 20000, quantity: 1 },
      ],
    },
    {
      id: "b",
      seller: "toko-b",
      items: [{ id: 3, price: 30000, quantity: 1 }],
    },
  ];
  let used = 0;
  const client = {
    async query(sql) {
      if (sql.includes(".vouchers"))
        return {
          rows: [
            {
              id: "voucher",
              owner: "toko-a",
              category: "Fashion",
              kind: "percent",
              value: 25,
              minimum: 10000,
              max_discount: 3000,
              quota: 4,
              per_customer: 1,
            },
          ],
        };
      if (sql.includes(".payments"))
        return { rows: [{ total: used, personal: used }] };
      assert.match(sql, /\.products/);
      return {
        rows: [
          { id: 1, category: "Fashion" },
          { id: 2, category: "Elektronik" },
          { id: 3, category: "Fashion" },
        ],
      };
    },
  };
  const result = await calculateVoucher(
    client,
    "POTONG25",
    "pembeli",
    groups,
    true,
  );
  assert.equal(result.total, 3000);
  assert.deepEqual([...result.discounts], [["a", 3000]]);
  used = 1;
  await assert.rejects(
    calculateVoucher(client, "POTONG25", "pembeli", groups, true),
    { status: 409 },
  );
});

test("alokasi lintas toko menjumlah tepat dan menyisakan nilai tiap pesanan", async () => {
  const groups = [101, 1000, 104].map((price, id) => ({
    id,
    items: [{ id, price, quantity: 1 }],
  }));
  const client = {
    async query(sql) {
      return {
        rows: [
          sql.includes(".vouchers")
            ? {
                id: "voucher",
                kind: "fixed",
                value: 1204,
                minimum: 0,
                quota: 1,
                per_customer: 1,
              }
            : { total: 0, personal: 0 },
        ],
      };
    },
  };
  const result = await calculateVoucher(
    client,
    "LINTASTOKO",
    "pembeli",
    groups,
  );
  assert.equal(result.total, 1202);
  assert.equal(
    [...result.discounts.values()].reduce((total, amount) => total + amount, 0),
    result.total,
  );
  for (const group of groups)
    assert.equal(group.items[0].price - result.discounts.get(group.id), 1);
});
