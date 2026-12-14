export function navigate(to, { replace = false } = {}) {
  if (typeof to !== "string" || !to) return false;
  let url;
  try {
    url = new URL(to, location.origin);
  } catch {
    return false;
  }
  if (url.origin !== location.origin) return false;
  const next = url.pathname + url.search + url.hash;
  if (next === location.pathname + location.search + location.hash)
    return false;
  if (replace) history.replaceState(null, "", next);
  else history.pushState(null, "", next);
  window.dispatchEvent(new Event("lapak-serba-ada-navigate"));
  return true;
}

export function currentPath() {
  return location.pathname.replace(/\/+$/, "") || "/";
}
