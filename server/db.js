import { Pool, types } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import {
  bigint,
  boolean,
  integer,
  pgSchema,
  text,
} from "drizzle-orm/pg-core";

types.setTypeParser(types.builtins.INT8, (value) => {
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : value;
});

function databaseConnectionString() {
  const {
    DB_HOST,
    DB_PORT,
    DB_USER,
    DB_PASSWORD,
    DB_NAME,
    DB_SSLMODE,
    DB_CHANNEL_BINDING,
  } = process.env;
  if (!DB_HOST || !DB_USER || !DB_PASSWORD || !DB_NAME)
    return process.env.DATABASE_URL;

  const connection = new URL("postgresql://localhost");
  connection.hostname = DB_HOST;
  if (DB_PORT) connection.port = DB_PORT;
  connection.username = DB_USER;
  connection.password = DB_PASSWORD;
  connection.pathname = "/" + DB_NAME;
  if (DB_SSLMODE) connection.searchParams.set("sslmode", DB_SSLMODE);
  if (DB_CHANNEL_BINDING)
    connection.searchParams.set("channel_binding", DB_CHANNEL_BINDING);
  return connection.toString();
}

export const pool = new Pool({
  connectionString: databaseConnectionString(),
  connectionTimeoutMillis: 10000,
});
export const db = drizzle(pool);
export const catalog = pgSchema("lapakserbada").table("products", {
  id: integer().primaryKey(),
  name: text().notNull(),
  shop: text().notNull(),
  category: text().notNull(),
  price: bigint({ mode: "number" }).notNull(),
  oldPrice: bigint("old_price", { mode: "number" }),
  rating: text().notNull(),
  sold: integer().notNull(),
  stock: integer().notNull(),
  image: text().notNull(),
  description: text().notNull(),
  active: boolean().notNull(),
  axes: text("variant_axes").array().notNull(),
  photoIds: text("gallery_ids").array(),
  affiliateEnabled: boolean("affiliate_enabled").notNull(),
});
export const query = (sql, values) => pool.query(sql, values);
export function notify(client, recipient, key, message) {
  return client.query(
    `WITH inserted AS (
    INSERT INTO lapakserbada.notifications(recipient,event_key,message) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING recipient,event_key,message
  ) INSERT INTO lapakserbada.whatsapp_outbox(recipient,event_key,phone,message)
    SELECT i.recipient,i.event_key,u.whatsapp,i.message FROM inserted i JOIN lapakserbada.users u ON u.id=i.recipient
    WHERE u.whatsapp_updates AND u.whatsapp IS NOT NULL AND (
      i.event_key LIKE 'order:%' OR i.event_key LIKE 'payment-created:%' OR i.event_key LIKE 'awb:%'
      OR i.event_key LIKE 'shipment:%' OR i.event_key LIKE 'shipment-failed:%'
      OR i.event_key LIKE 'delivered:%' OR i.event_key LIKE 'refund:%')
    ON CONFLICT DO NOTHING`,
    [recipient, key, message],
  );
}
export async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
