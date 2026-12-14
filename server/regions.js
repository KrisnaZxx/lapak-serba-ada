import { readFileSync } from "node:fs";

const regions = JSON.parse(
  readFileSync(new URL("./data/regions.json", import.meta.url), "utf8"),
);
const children = new Map();
for (const [code, [name, zipcode]] of Object.entries(regions)) {
  const dot = code.lastIndexOf(".");
  const parent = dot < 0 ? "" : code.slice(0, dot);
  if (!children.has(parent)) children.set(parent, []);
  children.get(parent).push({ code, name, ...(zipcode ? { zipcode } : {}) });
}
const alphabet = new Intl.Collator("id");
for (const options of children.values())
  options.sort((a, b) => alphabet.compare(a.name, b.name));

export const regionOptions = (parent) => children.get(parent) || [];
const districtCode = /^\d{2}\.\d{2}\.\d{2}\.\d{4}$/;
const cityName = (name) =>
  name.replace(/^(?:Kabupaten|Kota)(?: Administrasi)? /i, "");
const provinceName = (name) =>
  ({
    "Daerah Khusus Ibukota Jakarta": "DKI Jakarta",
    "Daerah Istimewa Yogyakarta": "DI Yogyakarta",
  })[name] || name;

export function regionLocation(code) {
  if (typeof code !== "string" || !districtCode.test(code) || !regions[code])
    return null;
  return {
    province: provinceName(regions[code.slice(0, 2)][0]),
    city: cityName(regions[code.slice(0, 5)][0]),
    district: regions[code.slice(0, 8)][0],
    subdistrict: regions[code][0],
    zipcode: regions[code][1],
  };
}

export function comparableRegion(name, field) {
  const text = typeof name === "string" ? name.trim() : "";
  const normalized =
    field === "city"
      ? cityName(text)
      : field === "province"
        ? provinceName(text)
        : text;
  return normalized.toLowerCase().replace(/[^\p{L}\d]/gu, "");
}

export function addressWithRegion(address) {
  if (!address) return address;
  const location = address.location || {};
  const fields = ["province", "city", "district", "subdistrict"];
  let candidates = [""];
  for (const field of fields) {
    candidates = candidates
      .flatMap(regionOptions)
      .filter(
        ({ name }) =>
          comparableRegion(name, field) ===
          comparableRegion(location[field], field),
      )
      .map(({ code }) => code);
  }
  const code =
    candidates.find(
      (candidate) => regions[candidate]?.[1] === location.zipcode,
    ) || (candidates.length === 1 ? candidates[0] : undefined);
  return code ? { ...address, regionCode: code } : address;
}

let searchIndex = null;
function ensureSearchIndex() {
  if (searchIndex) return searchIndex;
  searchIndex = [];
  for (const [code, [subdistrict, zipcode]] of Object.entries(regions)) {
    if (!districtCode.test(code)) continue;
    const province = provinceName(regions[code.slice(0, 2)]?.[0] || "");
    const city = cityName(regions[code.slice(0, 5)]?.[0] || "");
    const district = regions[code.slice(0, 8)]?.[0] || "";
    const label = `${subdistrict}, ${district}, ${city}, ${province}${zipcode ? " " + zipcode : ""}`;
    searchIndex.push({
      code,
      label,
      zipcode: zipcode || "",
      haystack: label.toLowerCase(),
    });
  }
  return searchIndex;
}

export function searchRegions(rawQuery, limit = 12) {
  const tokens = String(rawQuery || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length || tokens.join("").length < 2) return [];
  const index = ensureSearchIndex();
  const matches = [];
  for (const entry of index) {
    if (tokens.every((token) => entry.haystack.includes(token))) {
      matches.push({ code: entry.code, label: entry.label, zipcode: entry.zipcode });
      if (matches.length >= limit) break;
    }
  }
  return matches;
}
