const KEYS = {
  serverUrl: "tesllyfin.serverUrl",
  accessToken: "tesllyfin.accessToken",
  userId: "tesllyfin.userId",
  deviceId: "tesllyfin.deviceId",
  quality: "tesllyfin.quality",
} as const;

export interface Session {
  serverUrl: string;
  accessToken: string;
  userId: string;
  deviceId: string;
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function getDeviceId(): string {
  const existing = localStorage.getItem(KEYS.deviceId);
  if (existing) return existing;
  const id = randomId();
  localStorage.setItem(KEYS.deviceId, id);
  return id;
}

export function loadSession(): Session | null {
  const serverUrl = localStorage.getItem(KEYS.serverUrl);
  const accessToken = localStorage.getItem(KEYS.accessToken);
  const userId = localStorage.getItem(KEYS.userId);
  const deviceId = getDeviceId();
  if (!serverUrl || !accessToken || !userId) return null;
  return { serverUrl, accessToken, userId, deviceId };
}

export function saveSession(session: Omit<Session, "deviceId"> & { deviceId?: string }): Session {
  const deviceId = session.deviceId ?? getDeviceId();
  localStorage.setItem(KEYS.serverUrl, session.serverUrl);
  localStorage.setItem(KEYS.accessToken, session.accessToken);
  localStorage.setItem(KEYS.userId, session.userId);
  localStorage.setItem(KEYS.deviceId, deviceId);
  return { ...session, deviceId };
}

export function clearSession(): void {
  localStorage.removeItem(KEYS.serverUrl);
  localStorage.removeItem(KEYS.accessToken);
  localStorage.removeItem(KEYS.userId);
}

export function loadQuality(): string {
  return localStorage.getItem(KEYS.quality) ?? "medium";
}

export function saveQuality(quality: string): void {
  localStorage.setItem(KEYS.quality, quality);
}

export function peekServerUrl(): string {
  return localStorage.getItem(KEYS.serverUrl) ?? "";
}
