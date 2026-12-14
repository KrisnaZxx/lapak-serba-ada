ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS variant_axes text[] NOT NULL DEFAULT '{}';
ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS gallery_ids uuid[];
ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS published boolean NOT NULL DEFAULT true;
ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS affiliate_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS inventory_version integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS lapakserbada.product_variants (
  id uuid PRIMARY KEY,
  product_id integer NOT NULL REFERENCES lapakserbada.products(id) ON DELETE CASCADE,
  options text[] NOT NULL,
  price bigint NOT NULL CHECK(price > 0),
  stock integer NOT NULL CHECK(stock >= 0),
  weight_grams integer NOT NULL CHECK(weight_grams > 0),
  active boolean NOT NULL DEFAULT true,
  photo_id uuid
);
CREATE INDEX IF NOT EXISTS product_variants_product ON lapakserbada.product_variants(product_id) WHERE active;
CREATE TABLE IF NOT EXISTS lapakserbada.product_gallery (
  id uuid PRIMARY KEY,
  product_id integer NOT NULL REFERENCES lapakserbada.products(id) ON DELETE CASCADE,
  mime text NOT NULL,
  object_key text,
  content bytea,
  UNIQUE NULLS NOT DISTINCT (product_id,object_key),
  CHECK(object_key IS NOT NULL OR content IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS lapakserbada.product_drafts (
  product_id integer PRIMARY KEY REFERENCES lapakserbada.products(id) ON DELETE CASCADE,
  creation_key uuid UNIQUE,
  data jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pending_order_items ON lapakserbada.orders USING gin(items) WHERE status='pending';

CREATE TABLE IF NOT EXISTS lapakserbada.catalog_activity (
  customer uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('search','view')),
  value text NOT NULL,
  category text,
  bucket bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(customer,kind,value,bucket)
);
CREATE INDEX IF NOT EXISTS catalog_activity_recent ON lapakserbada.catalog_activity(customer,created_at DESC);

CREATE TABLE IF NOT EXISTS lapakserbada.affiliate_links (
  id uuid PRIMARY KEY,
  affiliate uuid NOT NULL REFERENCES lapakserbada.users(id),
  product_id integer NOT NULL REFERENCES lapakserbada.products(id),
  UNIQUE(affiliate,product_id)
);
CREATE TABLE IF NOT EXISTS lapakserbada.affiliate_visits (
  visitor uuid NOT NULL,
  product_id integer NOT NULL REFERENCES lapakserbada.products(id),
  link_id uuid NOT NULL REFERENCES lapakserbada.affiliate_links(id),
  clicked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(visitor,product_id)
);

CREATE TABLE IF NOT EXISTS lapakserbada.flash_sales (
  id uuid PRIMARY KEY,
  product_id integer NOT NULL REFERENCES lapakserbada.products(id),
  variant_id uuid REFERENCES lapakserbada.product_variants(id),
  price bigint NOT NULL CHECK(price > 0),
  quota integer NOT NULL CHECK(quota > 0),
  reserved integer NOT NULL DEFAULT 0 CHECK(reserved >= 0 AND reserved <= quota),
  status text NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','approved','rejected')),
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(status <> 'approved' OR (starts_at IS NOT NULL AND ends_at > starts_at))
);
CREATE INDEX IF NOT EXISTS flash_sales_schedule ON lapakserbada.flash_sales(product_id,starts_at,ends_at) WHERE status='approved';

ALTER TABLE lapakserbada.orders ADD COLUMN IF NOT EXISTS financials jsonb;
ALTER TABLE lapakserbada.orders ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
ALTER TABLE lapakserbada.orders ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE lapakserbada.orders ADD COLUMN IF NOT EXISTS completion_source text;
ALTER TABLE lapakserbada.orders ADD COLUMN IF NOT EXISTS shipment_history jsonb NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS order_delivery_due ON lapakserbada.orders(delivered_at) WHERE status='paid' AND completed_at IS NULL;
CREATE INDEX IF NOT EXISTS orders_seller_escrow ON lapakserbada.orders((financials->>'seller')) WHERE status='paid' AND completed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS shipment_external_id ON lapakserbada.orders(shipment_id) WHERE shipment_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS lapakserbada.shipment_events (
  id text PRIMARY KEY,
  order_id uuid REFERENCES lapakserbada.orders(id),
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lapakserbada.wallet_accounts (
  id text PRIMARY KEY,
  balance bigint NOT NULL DEFAULT 0,
  CHECK(balance >= 0 OR id IN ('midtrans','settled-bank','aidipay','shipping','platform'))
);
CREATE TABLE IF NOT EXISTS lapakserbada.wallet_transfers (
  event_key text PRIMARY KEY,
  debit text NOT NULL REFERENCES lapakserbada.wallet_accounts(id),
  credit text NOT NULL REFERENCES lapakserbada.wallet_accounts(id),
  amount bigint NOT NULL CHECK(amount > 0),
  kind text NOT NULL,
  reference uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(debit <> credit)
);
CREATE INDEX IF NOT EXISTS wallet_transfers_debit ON lapakserbada.wallet_transfers(debit,created_at DESC);
CREATE INDEX IF NOT EXISTS wallet_transfers_credit ON lapakserbada.wallet_transfers(credit,created_at DESC);
CREATE TABLE IF NOT EXISTS lapakserbada.wallet_topups (
  id uuid PRIMARY KEY,
  customer uuid NOT NULL REFERENCES lapakserbada.users(id),
  amount bigint NOT NULL CHECK(amount > 0),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','expired','cancelled','failed','review')),
  payment_url text,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_topups_customer ON lapakserbada.wallet_topups(customer,created_at DESC);
CREATE INDEX IF NOT EXISTS wallet_topups_pending_check ON lapakserbada.wallet_topups(checked_at NULLS FIRST) WHERE status='pending';
CREATE TABLE IF NOT EXISTS lapakserbada.wallet_withdrawals (
  id uuid PRIMARY KEY,
  customer uuid NOT NULL REFERENCES lapakserbada.users(id),
  source text NOT NULL CHECK(source IN ('user','platform')),
  amount bigint NOT NULL CHECK(amount > 0),
  bank text NOT NULL,
  account_name text NOT NULL,
  account_number text NOT NULL,
  status text NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','processing','paid','rejected')),
  processed_by uuid REFERENCES lapakserbada.users(id),
  reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_withdrawals_customer ON lapakserbada.wallet_withdrawals(customer,created_at DESC);
CREATE INDEX IF NOT EXISTS wallet_withdrawals_queue ON lapakserbada.wallet_withdrawals(created_at DESC) WHERE status IN ('requested','processing');
CREATE UNIQUE INDEX IF NOT EXISTS wallet_withdrawals_transfer_ref
  ON lapakserbada.wallet_withdrawals(lower(reference)) WHERE status='paid';

CREATE TABLE IF NOT EXISTS lapakserbada.categories (
  name text PRIMARY KEY,
  created_by uuid REFERENCES lapakserbada.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS categories_name_lower_unique
  ON lapakserbada.categories(lower(name));

CREATE TABLE IF NOT EXISTS lapakserbada.ppob_orders (
  id uuid PRIMARY KEY,
  customer uuid NOT NULL REFERENCES lapakserbada.users(id),
  product_code text NOT NULL,
  product_name text NOT NULL,
  category text NOT NULL,
  recipient text NOT NULL,
  price bigint NOT NULL CHECK(price > 0),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','successful','failed','refunded')),
  provider_id text UNIQUE,
  serial_number text,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ppob_orders_customer ON lapakserbada.ppob_orders(customer,created_at DESC);
CREATE INDEX IF NOT EXISTS ppob_orders_pending_check ON lapakserbada.ppob_orders(checked_at NULLS FIRST) WHERE status='pending';

CREATE TABLE IF NOT EXISTS lapakserbada.user_cart_items (
  customer uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  item_key text NOT NULL,
  product_id integer NOT NULL REFERENCES lapakserbada.products(id) ON DELETE CASCADE,
  variant_id uuid REFERENCES lapakserbada.product_variants(id) ON DELETE CASCADE,
  quantity integer NOT NULL CHECK(quantity > 0 AND quantity <= 50),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(customer, item_key)
);
CREATE INDEX IF NOT EXISTS user_cart_items_customer ON lapakserbada.user_cart_items(customer, updated_at DESC);

CREATE TABLE IF NOT EXISTS lapakserbada.user_wishlist_items (
  customer uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  product_id integer NOT NULL REFERENCES lapakserbada.products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(customer, product_id)
);

ALTER TABLE lapakserbada.addresses ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false;
ALTER TABLE lapakserbada.orders ADD COLUMN IF NOT EXISTS complaint_category text;
ALTER TABLE lapakserbada.orders ADD COLUMN IF NOT EXISTS complaint_photos jsonb NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS lapakserbada.complaint_evidence (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES lapakserbada.orders(id) ON DELETE CASCADE,
  owner uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  mime text NOT NULL,
  object_key text,
  content bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(object_key IS NOT NULL OR content IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS complaint_evidence_order ON lapakserbada.complaint_evidence(order_id);

CREATE TABLE IF NOT EXISTS lapakserbada.user_bank_accounts (
  id uuid PRIMARY KEY,
  customer uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  bank text NOT NULL,
  account_name text NOT NULL,
  account_number text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_bank_accounts_customer ON lapakserbada.user_bank_accounts(customer, created_at DESC);

ALTER TABLE lapakserbada.affiliate_links ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE lapakserbada.stores ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE lapakserbada.stores ADD COLUMN IF NOT EXISTS holiday_mode boolean NOT NULL DEFAULT false;
ALTER TABLE lapakserbada.stores ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE lapakserbada.users ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE lapakserbada.users ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE lapakserbada.users ADD COLUMN IF NOT EXISTS google_sub text;
CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_unique ON lapakserbada.users(google_sub) WHERE google_sub IS NOT NULL;
ALTER TABLE lapakserbada.profile_photos ADD COLUMN IF NOT EXISTS object_key text;
ALTER TABLE lapakserbada.profile_photos ALTER COLUMN content DROP NOT NULL;
ALTER TABLE lapakserbada.ppob_orders ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'wallet';
ALTER TABLE lapakserbada.ppob_orders ADD COLUMN IF NOT EXISTS payment_url text;
ALTER TABLE lapakserbada.ppob_orders ADD COLUMN IF NOT EXISTS sent_at timestamptz;
-- Pesanan lama yang sudah pernah dikirim ke penyedia dianggap sudah terkirim,
-- sehingga kirim ulang tidak pernah memicu refund otomatis.
UPDATE lapakserbada.ppob_orders SET sent_at=COALESCE(checked_at,created_at)
  WHERE sent_at IS NULL AND status IN ('successful','failed','refunded')
     OR (sent_at IS NULL AND status='pending' AND created_at<now()-interval '1 minute');
ALTER TABLE lapakserbada.ppob_orders DROP CONSTRAINT IF EXISTS ppob_orders_status_check;
ALTER TABLE lapakserbada.ppob_orders ADD CONSTRAINT ppob_orders_status_check
  CHECK(status IN ('unpaid','pending','successful','failed','refunded','expired','cancelled'));
ALTER TABLE lapakserbada.wallet_accounts DROP CONSTRAINT IF EXISTS wallet_accounts_balance_check;
ALTER TABLE lapakserbada.wallet_accounts ADD CONSTRAINT wallet_accounts_balance_check
  CHECK(balance >= 0 OR id IN ('midtrans','settled-bank','melostore','aidipay','shipping','platform'));

CREATE TABLE IF NOT EXISTS lapakserbada.review_photos (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES lapakserbada.orders(id) ON DELETE CASCADE,
  product_id integer NOT NULL REFERENCES lapakserbada.products(id) ON DELETE CASCADE,
  owner uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  mime text NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),
  object_key text,
  content bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(object_key IS NOT NULL OR content IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS review_photos_order_product ON lapakserbada.review_photos(order_id, product_id);

ALTER TABLE lapakserbada.stores ADD COLUMN IF NOT EXISTS flash_sale_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS flash_sale_opt_in boolean NOT NULL DEFAULT false;
ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS flash_sale_discount_pct integer NOT NULL DEFAULT 15;
ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS image_hash text;
ALTER TABLE lapakserbada.products ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS lapakserbada.store_photos (
  owner uuid PRIMARY KEY REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  id uuid NOT NULL UNIQUE,
  mime text NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),
  object_key text,
  content bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(object_key IS NOT NULL OR content IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS lapakserbada.store_chats (
  id uuid PRIMARY KEY,
  buyer uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  store_owner uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  product_id integer REFERENCES lapakserbada.products(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(buyer, store_owner)
);
CREATE INDEX IF NOT EXISTS store_chats_buyer ON lapakserbada.store_chats(buyer, updated_at DESC);
CREATE INDEX IF NOT EXISTS store_chats_owner ON lapakserbada.store_chats(store_owner, updated_at DESC);

CREATE TABLE IF NOT EXISTS lapakserbada.store_chat_messages (
  id uuid PRIMARY KEY,
  chat_id uuid NOT NULL REFERENCES lapakserbada.store_chats(id) ON DELETE CASCADE,
  sender uuid NOT NULL REFERENCES lapakserbada.users(id) ON DELETE CASCADE,
  body text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS store_chat_messages_chat ON lapakserbada.store_chat_messages(chat_id, created_at);
CREATE INDEX IF NOT EXISTS ppob_orders_success_check ON lapakserbada.ppob_orders(checked_at NULLS FIRST) WHERE status='successful' AND provider_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS catalog_activity_created_at ON lapakserbada.catalog_activity(created_at);
CREATE INDEX IF NOT EXISTS affiliate_visits_clicked_at ON lapakserbada.affiliate_visits(clicked_at);
CREATE INDEX IF NOT EXISTS flash_sales_active_ends ON lapakserbada.flash_sales(ends_at,id) WHERE status='approved';
