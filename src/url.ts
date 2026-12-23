export type UrlValidation =
  | { ok: true; url: string }
  | { ok: false; error: string };

export function normalizeServerUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function validateServerUrl(raw: string): UrlValidation {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter your Jellyfin server URL." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, error: "That server URL is not valid." };
  }

  if (parsed.protocol === "http:") {
    return {
      ok: false,
      error: "Tesllyfin requires HTTPS. HTTP Jellyfin URLs are blocked by the Tesla browser and mixed-content rules.",
    };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Server URL must start with https://." };
  }

  if (!parsed.hostname) {
    return { ok: false, error: "Server URL is missing a hostname." };
  }

  const path = parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.origin}${path}` };
}

export function joinUrl(base: string, path: string): string {
  const cleanBase = normalizeServerUrl(base);
  if (/^https?:\/\//i.test(path)) return path;
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${cleanBase}${cleanPath}`;
}

export function withApiKey(url: string, token: string): string {
  const parsed = new URL(url);
  if (!parsed.searchParams.has("api_key") && !parsed.searchParams.has("ApiKey")) {
    parsed.searchParams.set("api_key", token);
  }
  return parsed.toString();
}

export type QueryValue = string | number | boolean | undefined | null;
export type QueryParams = Record<string, QueryValue | QueryValue[]>;

export function applyQuery(target: URL, query?: QueryParams): URL {
  if (!query) return target;
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (entry === undefined || entry === null || entry === "") continue;
        target.searchParams.append(key, String(entry));
      }
      continue;
    }
    target.searchParams.set(key, String(value));
  }
  return target;
}

export function ticksToSeconds(ticks: number | undefined | null): number {
  if (!ticks) return 0;
  return ticks / 10_000_000;
}

export function secondsToTicks(seconds: number): number {
  return Math.max(0, Math.round(seconds * 10_000_000));
}

export function formatTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";
  const s = Math.floor(totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }
  return `${m}:${String(sec).padStart(2, "0")}`;
}
