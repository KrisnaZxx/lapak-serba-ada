import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { avatarImage, productImageSize, validPhoto } from "./images.js";
import { usernameOf } from "./security.js";

test("username normalizes casing without silently truncating invalid input", () => {
  assert.equal(usernameOf("  Belanja_12 "), "belanja_12");
  for (const input of ["ab", "a".repeat(25), "dua kata", "nama@toko", null])
    assert.equal(usernameOf(input), "");
});

test("large uploads become small WebP variants", async () => {
  const input = await sharp({
    create: { width: 1800, height: 1200, channels: 3, background: "green" },
  })
    .png()
    .toBuffer();
  const avatar = await avatarImage(input);
  const detail = await productImageSize(input, 800);
  const [a, d] = await Promise.all([
    sharp(avatar).metadata(),
    sharp(detail).metadata(),
  ]);
  assert.deepEqual([a.format, a.width, a.height], ["webp", 192, 192]);
  assert.deepEqual([d.format, d.width, d.height], ["webp", 800, 533]);
  assert.ok(avatar.length < 512 * 1024);
});

test("validPhoto strips MIME parameters and rejects mismatched bytes", async () => {
  const png = await sharp({
    create: { width: 16, height: 16, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  assert.equal(validPhoto("image/png; charset=binary", png), true);
  assert.equal(validPhoto("image/jpeg", png), false);
});

test("extreme single-axis dimensions are rejected before resize", async () => {
  const bomb = await sharp({
    create: { width: 7000, height: 100, channels: 3, background: "black" },
  })
    .png()
    .toBuffer();
  await assert.rejects(() => productImageSize(bomb, 320), /Dimensi gambar/);
  await assert.rejects(() => avatarImage(bomb), /Dimensi gambar/);
});
