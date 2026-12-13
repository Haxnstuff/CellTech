/** API and SSE streaming helpers for CellGemma Studio (Local). */

function extractErrorMessage(data, fallback) {
  if (!data || typeof data !== "object") return fallback;
  const detail = data.detail;
  if (Array.isArray(detail) && detail.length > 0) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const loc = Array.isArray(item.loc)
            ? item.loc.filter((seg) => seg !== "body").join(".")
            : item.loc
            ? String(item.loc)
            : "";
          const msg = item.msg || item.message || JSON.stringify(item);
          return loc ? `${loc}: ${msg}` : String(msg);
        }
        return String(item);
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join("; ");
  }
  if (typeof detail === "string" && detail.trim()) return detail;
  if (detail && typeof detail === "object") {
    return detail.msg || detail.message || JSON.stringify(detail);
  }
  if (typeof data.error === "string" && data.error.trim()) return data.error;
  return fallback;
}

export async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      msg = extractErrorMessage(data, msg);
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }
  return res.json();
}

function processSseChunk(chunk, onEvent) {
  const lines = chunk.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const jsonStr = line.slice(5).trim();
    if (!jsonStr) continue;
    let evt;
    try {
      evt = JSON.parse(jsonStr);
    } catch {
      throw new Error("Stream interrupted with an incomplete server event. Please retry.");
    }
    onEvent(evt);
  }
}

export async function streamSsePost(url, body, onEvent, signal) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      msg = extractErrorMessage(data, msg);
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || "";

    for (const chunk of parts) {
      if (chunk.trim()) {
        processSseChunk(chunk, onEvent);
      }
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const chunk of buffer.split(/\r?\n\r?\n/)) {
      if (chunk.trim()) {
        processSseChunk(chunk, onEvent);
      }
    }
  }
}
