const initialBalance = 100_000;
const productsByCategory = {
  PULSA: [
    {
      code: "SANDBOX_PULSA_10",
      name: "Telkomsel 10.000",
      operator: "Telkomsel",
      price: 11_000,
    },
    {
      code: "SANDBOX_PULSA_20",
      name: "XL 20.000",
      operator: "XL",
      price: 21_000,
    },
  ],
  DATA: [
    {
      code: "SANDBOX_DATA_3",
      name: "Telkomsel 3 GB",
      operator: "Telkomsel",
      price: 24_000,
    },
    { code: "SANDBOX_DATA_5", name: "XL 5 GB", operator: "XL", price: 35_000 },
  ],
  PLN_PRA: [
    {
      code: "SANDBOX_PLN_20",
      name: "Token PLN 20.000",
      operator: "PLN",
      price: 21_500,
    },
    {
      code: "SANDBOX_PLN_50",
      name: "Token PLN 50.000",
      operator: "PLN",
      price: 51_500,
    },
  ],
  EWALLET: [
    {
      code: "SANDBOX_DANA_20",
      name: "DANA 20.000",
      operator: "DANA",
      price: 21_000,
    },
    {
      code: "SANDBOX_DANA_50",
      name: "DANA 50.000",
      operator: "DANA",
      price: 51_000,
    },
  ],
  GAME: [
    {
      code: "SANDBOX_ML_86",
      name: "86 Diamonds",
      operator: "Mobile Legends",
      price: 21_500,
    },
    {
      code: "SANDBOX_FF_140",
      name: "140 Diamonds",
      operator: "Free Fire",
      price: 19_500,
    },
  ],
};

export const sandboxRecipients = {
  PULSA: "080000000000",
  DATA: "080000000000",
  PLN_PRA: "00000000000",
  EWALLET: "080000000000",
  GAME: "12345678(1234)",
};

// Simpan saldo dan riwayat uji selama dokumen browser masih terbuka.
let balance = initialBalance;
let orders = [];

export function sandboxProducts(category) {
  return { available: true, products: productsByCategory[category] };
}

export function sandboxWallet() {
  return { balance, orders };
}

export function refillSandboxWallet() {
  balance = initialBalance;
}

export function simulatePpob(order, simulateFailure) {
  const existing = orders.find(({ id }) => id === order.id);
  if (existing) return { status: existing.status };

  const product = productsByCategory[order.category]?.find(
    ({ code }) => code === order.code,
  );
  if (!product || product.price !== order.amount)
    throw new Error("Harga atau produk berubah. Pilih kembali dari daftar.");
  if (balance < product.price) throw new Error("Saldo Wallet tidak mencukupi.");

  const status = simulateFailure ? "failed" : "successful";
  if (status === "successful") balance -= product.price;

  const entry = {
    id: order.id,
    category: order.category,
    product_name: product.name,
    recipient: sandboxRecipients[order.category],
    price: product.price,
    status,
    created_at: new Date().toISOString(),
    serial_number:
      status === "successful" && order.category === "PLN_PRA"
        ? "0000 0000 0000 0000 0000"
        : null,
  };
  orders = [entry, ...orders].slice(0, 35);
  return { status };
}
