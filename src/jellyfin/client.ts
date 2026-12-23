import { applyQuery, joinUrl, withApiKey, type QueryParams } from "../url";
import type {
  AuthResult,
  BaseItem,
  MediaSegment,
  PlaybackInfoResponse,
  PublicSystemInfo,
  QueryResult,
  QuickConnectResult,
} from "./types";
import { buildPlaybackInfoBody, type PlaybackProfileOptions } from "./profile";

export const CLIENT_NAME = "Tesllyfin";
export const CLIENT_VERSION = "1.0.0";
export const DEVICE_NAME = "Tesla Browser";

export class JellyfinError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = "JellyfinError";
    this.status = status;
  }
}

export interface JellyfinClientOptions {
  serverUrl: string;
  deviceId: string;
  accessToken?: string;
  userId?: string;
}

export function authorizationHeader(deviceId: string, token?: string): string {
  const parts = [
    `Client="${CLIENT_NAME}"`,
    `Device="${DEVICE_NAME}"`,
    `DeviceId="${deviceId}"`,
    `Version="${CLIENT_VERSION}"`,
  ];
  if (token) parts.push(`Token="${token}"`);
  return `MediaBrowser ${parts.join(", ")}`;
}

export class JellyfinClient {
  serverUrl: string;
  deviceId: string;
  accessToken?: string;
  userId?: string;

  constructor(options: JellyfinClientOptions) {
    this.serverUrl = options.serverUrl.replace(/\/+$/, "");
    this.deviceId = options.deviceId;
    this.accessToken = options.accessToken;
    this.userId = options.userId;
  }

  headers(extra?: HeadersInit): Headers {
    const headers = new Headers(extra);
    headers.set("Accept", "application/json");
    headers.set("X-Emby-Authorization", authorizationHeader(this.deviceId, this.accessToken));
    if (this.accessToken) {
      headers.set("X-Emby-Token", this.accessToken);
    }
    return headers;
  }

  mediaHeaders(): HeadersInit {
    return {
      "X-Emby-Authorization": authorizationHeader(this.deviceId, this.accessToken),
      ...(this.accessToken ? { "X-Emby-Token": this.accessToken } : {}),
    };
  }

  url(path: string, query?: QueryParams): string {
    const target = new URL(joinUrl(this.serverUrl, path));
    applyQuery(target, query);
    return target.toString();
  }

  async request<T>(
    path: string,
    init: RequestInit & { query?: QueryParams } = {},
  ): Promise<T> {
    const { query, ...rest } = init;
    const headers = this.headers(rest.headers);
    if (rest.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    let response: Response;
    try {
      response = await fetch(this.url(path, query), { ...rest, headers });
    } catch (error) {
      throw new JellyfinError(
        error instanceof Error ? `Network error: ${error.message}` : "Network error",
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new JellyfinError(text || `Jellyfin request failed (${response.status})`, response.status);
    }
    if (response.status === 204) return undefined as T;
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      return (await response.text()) as T;
    }
    return (await response.json()) as T;
  }

  getPublicInfo(): Promise<PublicSystemInfo> {
    return this.request<PublicSystemInfo>("/System/Info/Public");
  }

  authenticateByName(username: string, password: string): Promise<AuthResult> {
    return this.request<AuthResult>("/Users/AuthenticateByName", {
      method: "POST",
      body: JSON.stringify({ Username: username, Pw: password }),
    });
  }

  quickConnectEnabled(): Promise<boolean> {
    return this.request<boolean>("/QuickConnect/Enabled");
  }

  initiateQuickConnect(): Promise<QuickConnectResult> {
    return this.request<QuickConnectResult>("/QuickConnect/Initiate", { method: "POST" });
  }

  pollQuickConnect(secret: string): Promise<QuickConnectResult> {
    return this.request<QuickConnectResult>("/QuickConnect/Connect", { query: { secret } });
  }

  authenticateWithQuickConnect(secret: string): Promise<AuthResult> {
    return this.request<AuthResult>("/Users/AuthenticateWithQuickConnect", {
      method: "POST",
      body: JSON.stringify({ Secret: secret }),
    });
  }

  getUserViews(): Promise<QueryResult<BaseItem>> {
    return this.request(`/Users/${this.userId}/Views`);
  }

  getResumeItems(): Promise<QueryResult<BaseItem>> {
    return this.request(`/Users/${this.userId}/Items/Resume`, {
      query: { Limit: 16, MediaTypes: "Video", Fields: "Overview,PrimaryImageAspectRatio" },
    });
  }

  getNextUp(): Promise<QueryResult<BaseItem>> {
    return this.request("/Shows/NextUp", {
      query: { UserId: this.userId, Limit: 16, Fields: "Overview" },
    });
  }

  getLatest(parentId?: string): Promise<BaseItem[]> {
    return this.request("/Users/" + this.userId + "/Items/Latest", {
      query: { Limit: 16, ParentId: parentId, Fields: "Overview" },
    });
  }

  getItems(options: {
    parentId?: string;
    includeItemTypes?: string;
    recursive?: boolean;
    searchTerm?: string;
    startIndex?: number;
    limit?: number;
    sortBy?: string;
  }): Promise<QueryResult<BaseItem>> {
    return this.request(`/Users/${this.userId}/Items`, {
      query: {
        ParentId: options.parentId,
        IncludeItemTypes: options.includeItemTypes,
        Recursive: options.recursive ?? false,
        SearchTerm: options.searchTerm,
        StartIndex: options.startIndex ?? 0,
        Limit: options.limit ?? 60,
        SortBy: options.sortBy ?? "SortName",
        SortOrder: "Ascending",
        Fields: "Overview,PrimaryImageAspectRatio",
        ImageTypeLimit: 1,
      },
    });
  }

  getItem(itemId: string): Promise<BaseItem> {
    return this.request(`/Users/${this.userId}/Items/${itemId}`);
  }

  getSeasons(seriesId: string): Promise<QueryResult<BaseItem>> {
    return this.request(`/Shows/${seriesId}/Seasons`, {
      query: { UserId: this.userId, Fields: "Overview" },
    });
  }

  getEpisodes(seriesId: string, seasonId?: string): Promise<QueryResult<BaseItem>> {
    return this.request(`/Shows/${seriesId}/Episodes`, {
      query: { UserId: this.userId, SeasonId: seasonId, Fields: "Overview" },
    });
  }

  getNextEpisode(seriesId: string, episodeId: string): Promise<BaseItem | null> {
    return this.getEpisodes(seriesId).then((result) => {
      const index = result.Items.findIndex((item) => item.Id === episodeId);
      if (index < 0) return null;
      return result.Items[index + 1] ?? null;
    });
  }

  imageUrl(item: BaseItem, maxWidth = 360): string {
    const tag = item.ImageTags?.Primary;
    const path = tag
      ? `/Items/${item.Id}/Images/Primary`
      : `/Items/${item.Id}/Images/Primary`;
    const url = this.url(path, { maxWidth, tag, quality: 80 });
    return this.accessToken ? withApiKey(url, this.accessToken) : url;
  }

  playbackInfo(itemId: string, options: PlaybackProfileOptions): Promise<PlaybackInfoResponse> {
    return this.request(`/Items/${itemId}/PlaybackInfo`, {
      method: "POST",
      query: { UserId: this.userId },
      body: JSON.stringify({
        UserId: this.userId,
        ...buildPlaybackInfoBody(options),
      }),
    });
  }

  resolveTranscodeUrl(transcodingUrl: string): string {
    const absolute = transcodingUrl.startsWith("http")
      ? transcodingUrl
      : joinUrl(this.serverUrl, transcodingUrl);
    return this.accessToken ? withApiKey(absolute, this.accessToken) : absolute;
  }

  subtitleUrl(itemId: string, mediaSourceId: string, index: number): string {
    const url = this.url(`/Videos/${itemId}/${mediaSourceId}/Subtitles/${index}/Stream.vtt`);
    return this.accessToken ? withApiKey(url, this.accessToken) : url;
  }

  async fetchText(url: string): Promise<string> {
    const response = await fetch(url, { headers: this.mediaHeaders() });
    if (!response.ok) throw new JellyfinError(`Subtitle request failed (${response.status})`, response.status);
    return response.text();
  }

  reportPlaying(payload: Record<string, unknown>): Promise<void> {
    return this.request("/Sessions/Playing", { method: "POST", body: JSON.stringify(payload) });
  }

  reportProgress(payload: Record<string, unknown>): Promise<void> {
    return this.request("/Sessions/Playing/Progress", { method: "POST", body: JSON.stringify(payload) });
  }

  reportStopped(payload: Record<string, unknown>): Promise<void> {
    return this.request("/Sessions/Playing/Stopped", { method: "POST", body: JSON.stringify(payload) });
  }

  stopEncoding(playSessionId: string): Promise<void> {
    return this.request("/Videos/ActiveEncodings", {
      method: "DELETE",
      query: { deviceId: this.deviceId, playSessionId },
    });
  }

  keepaliveRequest(path: string, init: RequestInit & { query?: QueryParams } = {}): void {
    const { query, ...rest } = init;
    const headers = this.headers(rest.headers);
    if (rest.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    void fetch(this.url(path, query), { ...rest, headers, keepalive: true }).catch(() => {
      // Unload teardown cannot surface network errors.
    });
  }

  reportStoppedKeepalive(payload: Record<string, unknown>): void {
    this.keepaliveRequest("/Sessions/Playing/Stopped", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  stopEncodingKeepalive(playSessionId: string): void {
    this.keepaliveRequest("/Videos/ActiveEncodings", {
      method: "DELETE",
      query: { deviceId: this.deviceId, playSessionId },
    });
  }

  async getMediaSegments(itemId: string, signal?: AbortSignal): Promise<MediaSegment[]> {
    const wanted = new Set(["Intro", "Outro", "Recap", "Preview", "Commercial"]);
    const filter = (items: MediaSegment[] | undefined) =>
      (items ?? []).filter((segment) => !segment.Type || wanted.has(segment.Type));
    try {
      const result = await this.request<QueryResult<MediaSegment>>(`/MediaSegments/${itemId}`, {
        query: { includeSegmentTypes: [...wanted] },
        signal,
      });
      return filter(result.Items);
    } catch {
      try {
        const result = await this.request<QueryResult<MediaSegment>>(`/MediaSegments/${itemId}`, { signal });
        return filter(result.Items);
      } catch {
        return [];
      }
    }
  }
}

export async function probeServer(serverUrl: string): Promise<{
  reachable: boolean;
  cors: boolean;
  https: boolean;
  info?: PublicSystemInfo;
  error?: string;
}> {
  const https = serverUrl.startsWith("https://");
  try {
    const response = await fetch(joinUrl(serverUrl, "/System/Info/Public"), {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return { reachable: true, cors: true, https, error: `HTTP ${response.status}` };
    }
    const info = (await response.json()) as PublicSystemInfo;
    return { reachable: true, cors: true, https, info };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    const cors = /cors|failed to fetch|networkerror/i.test(message);
    return { reachable: false, cors: !cors, https, error: message };
  }
}
