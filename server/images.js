import sharp from "sharp";

const MAX_INPUT_PIXELS = 30_000_000;
const MAX_DIMENSION = 6000;
const PROCESS_TIMEOUT_SECONDS = 4;

export function validPhoto(mime, image) {
  const baseMime =
    typeof mime === "string" ? mime.split(";")[0].trim().toLowerCase() : "";
  if (!Buffer.isBuffer(image) || image.length < 12) return false;
  if (baseMime === "image/jpeg")
    return image.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (baseMime === "image/png")
    return image
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (baseMime === "image/webp")
    return (
      image.toString("ascii", 0, 4) === "RIFF" &&
      image.toString("ascii", 8, 12) === "WEBP"
    );
  return false;
}

async function checkedPipeline(content) {
  const instance = sharp(content, {
    limitInputPixels: MAX_INPUT_PIXELS,
    pages: 1,
  }).timeout({ seconds: PROCESS_TIMEOUT_SECONDS });
  const meta = await instance.metadata();
  if (
    !meta.width ||
    !meta.height ||
    meta.width > MAX_DIMENSION ||
    meta.height > MAX_DIMENSION ||
    meta.width * meta.height > MAX_INPUT_PIXELS
  )
    throw new Error("Dimensi gambar melebihi batas.");
  return sharp(content, {
    limitInputPixels: MAX_INPUT_PIXELS,
    pages: 1,
  }).timeout({ seconds: PROCESS_TIMEOUT_SECONDS });
}

export async function avatarImage(content) {
  return (await checkedPipeline(content))
    .rotate()
    .resize(192, 192, { fit: "cover" })
    .webp({ quality: 82 })
    .toBuffer();
}

export async function productImageSize(content, width) {
  return (await checkedPipeline(content))
    .rotate()
    .resize(width, width, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: width <= 400 ? 75 : 80 })
    .toBuffer();
}
