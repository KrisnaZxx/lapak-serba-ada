import { randomUUID } from "node:crypto";
import { Router } from "express";
import { notify, query } from "./db.js";
import { clean, fail, limit, needUser } from "./security.js";

export const chat = Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

chat.get("/threads", async (req, res) => {
  const user = await needUser(req);
  const { rows } = await query(
    `SELECT c.id, c.buyer, c.store_owner, c.product_id, c.updated_at,
      s.name AS store_name, sp.id AS store_avatar_id,
      u.name AS buyer_name, pp.id AS buyer_avatar_id,
      p.name AS product_name,
      (SELECT m.body FROM lapakserbada.store_chat_messages m WHERE m.chat_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
      (SELECT count(*)::int FROM lapakserbada.store_chat_messages m WHERE m.chat_id=c.id AND m.sender<>$1 AND m.read_at IS NULL) AS unread_count
    FROM lapakserbada.store_chats c
    JOIN lapakserbada.stores s ON s.owner=c.store_owner
    JOIN lapakserbada.users u ON u.id=c.buyer
    LEFT JOIN lapakserbada.store_photos sp ON sp.owner=c.store_owner
    LEFT JOIN lapakserbada.profile_photos pp ON pp.owner=c.buyer
    LEFT JOIN lapakserbada.products p ON p.id=c.product_id
    WHERE c.buyer=$1 OR c.store_owner=$1
    ORDER BY c.updated_at DESC LIMIT 50`,
    [user.id],
  );
  res.json({
    threads: rows.map((row) => ({
      ...row,
      is_seller: row.store_owner === user.id,
      counterpart_name:
        row.store_owner === user.id ? row.buyer_name : row.store_name,
    })),
  });
});

chat.post("/start", async (req, res) => {
  const user = await needUser(req);
  await limit("chat-start:" + user.id, 30, 15);
  const storeName = clean(req.body?.storeName, 60);
  const productId = Number(req.body?.productId || 0) || null;
  if (!storeName) fail(400, "Toko tidak ditemukan.");
  const {
    rows: [store],
  } = await query(
    "SELECT owner, name FROM lapakserbada.stores WHERE name=$1 AND status='approved'",
    [storeName],
  );
  if (!store) fail(404, "Toko tidak ditemukan.");
  if (store.owner === user.id)
    fail(400, "Kamu tidak dapat mengirim chat ke tokomu sendiri.");
  const {
    rows: [thread],
  } = await query(
    `INSERT INTO lapakserbada.store_chats(id, buyer, store_owner, product_id)
     VALUES($1, $2, $3, $4)
     ON CONFLICT(buyer, store_owner) DO UPDATE
       SET product_id=COALESCE(excluded.product_id, store_chats.product_id), updated_at=now()
     RETURNING id`,
    [randomUUID(), user.id, store.owner, productId],
  );
  res.json({ id: thread.id, storeName: store.name });
});

chat.get("/threads/:id/messages", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Percakapan tidak ditemukan.");
  const {
    rows: [thread],
  } = await query(
    `SELECT c.id, c.buyer, c.store_owner, c.product_id,
      s.name AS store_name, u.name AS buyer_name, p.name AS product_name, p.price AS product_price
     FROM lapakserbada.store_chats c
     JOIN lapakserbada.stores s ON s.owner=c.store_owner
     JOIN lapakserbada.users u ON u.id=c.buyer
     LEFT JOIN lapakserbada.products p ON p.id=c.product_id
     WHERE c.id=$1 AND (c.buyer=$2 OR c.store_owner=$2)`,
    [req.params.id, user.id],
  );
  if (!thread) fail(404, "Percakapan tidak ditemukan.");
  await query(
    "UPDATE lapakserbada.store_chat_messages SET read_at=now() WHERE chat_id=$1 AND sender<>$2 AND read_at IS NULL",
    [thread.id, user.id],
  );
  const { rows: messages } = await query(
    `SELECT id, sender, body, read_at, created_at
     FROM lapakserbada.store_chat_messages
     WHERE chat_id=$1 ORDER BY created_at ASC LIMIT 120`,
    [thread.id],
  );
  res.json({
    thread: {
      ...thread,
      is_seller: thread.store_owner === user.id,
      counterpart_name:
        thread.store_owner === user.id ? thread.buyer_name : thread.store_name,
    },
    messages,
  });
});

chat.post("/threads/:id/messages", async (req, res) => {
  const user = await needUser(req);
  if (!uuid.test(req.params.id)) fail(404, "Percakapan tidak ditemukan.");
  await limit("chat-send:" + user.id, 60, 5);
  const body = clean(req.body?.body, 800);
  if (!body) fail(400, "Tulis pesan terlebih dahulu.");
  const {
    rows: [thread],
  } = await query(
    `SELECT c.id, c.buyer, c.store_owner, s.name AS store_name
     FROM lapakserbada.store_chats c
     JOIN lapakserbada.stores s ON s.owner=c.store_owner
     WHERE c.id=$1 AND (c.buyer=$2 OR c.store_owner=$2)`,
    [req.params.id, user.id],
  );
  if (!thread) fail(404, "Percakapan tidak ditemukan.");
  const msgId = randomUUID();
  const {
    rows: [message],
  } = await query(
    `INSERT INTO lapakserbada.store_chat_messages(id, chat_id, sender, body)
     VALUES($1, $2, $3, $4) RETURNING id, sender, body, read_at, created_at`,
    [msgId, thread.id, user.id, body],
  );
  await query("UPDATE lapakserbada.store_chats SET updated_at=now() WHERE id=$1", [
    thread.id,
  ]);
  const recipient = thread.buyer === user.id ? thread.store_owner : thread.buyer;
  const senderLabel =
    thread.store_owner === user.id ? thread.store_name : user.name;
  await notify(
    { query },
    recipient,
    "chat:" + msgId,
    `Pesan baru dari ${senderLabel}: "${body.slice(0, 80)}"`,
  ).catch(() => {});
  res.status(201).json({ message });
});
