export async function api(path, data) {
  const options =
    data === undefined
      ? {}
      : data &&
          typeof data === "object" &&
          Object.keys(data).length === 1 &&
          data.method === "DELETE"
        ? { method: "DELETE" }
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          };
  let response;
  try {
    response = await fetch("/api" + path, {
      ...options,
      signal: AbortSignal.timeout(12000),
    });
  } catch (error) {
    const isTimeout =
      error?.name === "TimeoutError" || error?.name === "AbortError";
    throw Object.assign(
      new Error(
        isTimeout
          ? "Permintaan terlalu lama. Periksa koneksi lalu coba lagi."
          : "Koneksi terputus. Periksa internet kamu lalu coba lagi.",
      ),
      { status: 0 },
    );
  }
  const result = await response.json().catch(() => undefined);
  if (!response.ok || result === undefined) {
    if (response.status === 401 && typeof window !== "undefined")
      window.dispatchEvent(new CustomEvent("lapak-serba-ada-unauthorized"));
    throw Object.assign(
      new Error(result?.error || "Layanan sedang tidak tersedia. Coba lagi."),
      { status: response.status },
    );
  }
  return result;
}
