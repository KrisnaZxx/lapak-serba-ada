import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";

const {
  R2_ACCOUNT_ID,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_BUCKET,
  R2_ENDPOINT,
  R2_REGION = "auto",
} = process.env;
const endpoint =
  R2_ENDPOINT ||
  (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : "");

export const r2Configured = Boolean(
  R2_ACCOUNT_ID &&
  R2_ACCESS_KEY_ID &&
  R2_SECRET_ACCESS_KEY &&
  R2_BUCKET &&
  endpoint,
);
const client = r2Configured
  ? new S3Client({
      region: R2_REGION,
      endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
      },
      maxAttempts: 2,
    })
  : null;

function requireClient() {
  if (!client)
    throw Object.assign(new Error("Penyimpanan foto belum dikonfigurasi."), {
      status: 503,
    });
  return client;
}

export async function readR2Photo(key) {
  const response = await requireClient().send(
    new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }),
  );
  return Buffer.from(await response.Body.transformToByteArray());
}

export async function putR2Photo(key, mime, image) {
  await requireClient().send(
    new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: key,
      Body: image,
      ContentType: mime,
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
}

export async function saveR2Photo(id, mime, image) {
  const extension = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  }[mime];
  const hash = createHash("sha256").update(image).digest("hex");
  const key = `lapakserbada/products/${id}/${hash}.${extension}`;
  await putR2Photo(key, mime, image);
  return key;
}
