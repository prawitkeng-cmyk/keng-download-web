/* Cloud Backend API client — REST + SSE progress stream with polling fallback */

export function normalizeApiBase(raw) {
  const cleaned = (raw || "").trim().replace(/\/+$/, "");
  if (!cleaned) return "";
  return cleaned;
}

function buildHeaders(apiKey, extra = {}) {
  const headers = { ...extra };
  if (apiKey && apiKey.trim()) {
    headers["X-API-Key"] = apiKey.trim();
  }
  return headers;
}

async function parseError(resp) {
  let detail = `HTTP ${resp.status}`;
  try {
    const data = await resp.json();
    if (data && typeof data.detail === "string") {
      detail = data.detail;
    }
  } catch {
    try {
      const txt = await resp.text();
      if (txt) detail = txt.slice(0, 240);
    } catch {
      // ignore
    }
  }
  const err = new Error(detail);
  err.status = resp.status;
  return err;
}

export async function checkHealth(apiBase, apiKey = "") {
  const base = normalizeApiBase(apiBase);
  const url = `${base}/api/health`;
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const resp = await fetch(url, {
      method: "GET",
      headers: buildHeaders(apiKey),
      signal: controller.signal,
    });
    if (!resp.ok) throw await parseError(resp);
    const data = await resp.json();
    const latencyMs = Math.round(performance.now() - started);
    return { ok: true, latencyMs, data, base };
  } finally {
    clearTimeout(timer);
  }
}

export async function inspectUrlApi(apiBase, apiKey, payload) {
  const base = normalizeApiBase(apiBase);
  const resp = await fetch(`${base}/api/inspect`, {
    method: "POST",
    headers: buildHeaders(apiKey, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      url: payload.url,
      cookies: payload.cookies || null,
      include_playlist: Boolean(payload.includePlaylist),
    }),
  });
  if (!resp.ok) throw await parseError(resp);
  return resp.json();
}

export async function createStreamTicketApi(apiBase, apiKey, payload) {
  const base = normalizeApiBase(apiBase);
  const resp = await fetch(`${base}/api/stream-ticket`, {
    method: "POST",
    headers: buildHeaders(apiKey, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      url: payload.url,
      filename: payload.filename || "download",
      headers: payload.headers || {},
    }),
  });
  if (!resp.ok) throw await parseError(resp);
  const data = await resp.json();
  return {
    ...data,
    absoluteUrl: `${base}${data.stream_url}`,
  };
}

export async function createJobApi(apiBase, apiKey, payload) {
  const base = normalizeApiBase(apiBase);
  const resp = await fetch(`${base}/api/jobs`, {
    method: "POST",
    headers: buildHeaders(apiKey, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw await parseError(resp);
  return resp.json();
}

export async function getJobApi(apiBase, apiKey, jobId) {
  const base = normalizeApiBase(apiBase);
  const resp = await fetch(`${base}/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "GET",
    headers: buildHeaders(apiKey),
  });
  if (!resp.ok) throw await parseError(resp);
  return resp.json();
}

export async function cancelJobApi(apiBase, apiKey, jobId) {
  const base = normalizeApiBase(apiBase);
  const resp = await fetch(`${base}/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
    headers: buildHeaders(apiKey),
  });
  if (!resp.ok && resp.status !== 404) throw await parseError(resp);
  return true;
}

/**
 * Subscribe to real-time SSE job updates, falling back cleanly to 1.2s polling
 * if EventSource is interrupted by a strict proxy or network hiccup.
 */
export function subscribeJobProgress(apiBase, apiKey, jobId, onUpdate, onDone) {
  const base = normalizeApiBase(apiBase);
  let closed = false;
  let pollTimer = null;
  let es = null;

  const stop = () => {
    closed = true;
    if (es) {
      es.close();
      es = null;
    }
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const handleSnapshot = (snap) => {
    if (closed) return;
    onUpdate(snap);
    if (snap.status === "ready" || snap.status === "error" || snap.status === "canceled") {
      stop();
      if (onDone) onDone(snap);
    }
  };

  const startPolling = () => {
    if (closed) return;
    const tick = async () => {
      if (closed) return;
      try {
        const snap = await getJobApi(base, apiKey, jobId);
        handleSnapshot(snap);
      } catch (err) {
        if (!closed && err.status === 404) {
          stop();
          if (onDone) onDone({ job_id: jobId, status: "error", error: "งานหมดอายุหรือถูกลบจากเซิร์ฟเวอร์" });
          return;
        }
      }
      if (!closed) {
        pollTimer = setTimeout(tick, 1200);
      }
    };
    tick();
  };

  if (typeof EventSource !== "undefined") {
    const qs = apiKey && apiKey.trim() ? `?api_key=${encodeURIComponent(apiKey.trim())}` : "";
    const streamUrl = `${base}/api/jobs/${encodeURIComponent(jobId)}/events${qs}`;
    try {
      es = new EventSource(streamUrl);
      es.onmessage = (event) => {
        try {
          const snap = JSON.parse(event.data);
          handleSnapshot(snap);
        } catch {
          // ignore malformed heartbeat
        }
      };
      es.onerror = () => {
        if (closed) return;
        if (es) {
          es.close();
          es = null;
        }
        startPolling();
      };
    } catch {
      startPolling();
    }
  } else {
    startPolling();
  }

  return stop;
}
