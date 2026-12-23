import { describe, expect, it, vi, afterEach } from "vitest";
import { authorizationHeader, JellyfinClient } from "../src/jellyfin/client";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Jellyfin API client", () => {
  it("builds the MediaBrowser authorization header", () => {
    const header = authorizationHeader("dev123", "tok");
    expect(header).toContain('Client="Tesllyfin"');
    expect(header).toContain('DeviceId="dev123"');
    expect(header).toContain('Token="tok"');
  });

  it("posts AuthenticateByName without storing a password", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://jellyfin.example.com/Users/AuthenticateByName");
      expect(init?.method).toBe("POST");
      const headers = new Headers(init?.headers);
      expect(headers.get("X-Emby-Authorization")).toContain("Tesllyfin");
      expect(JSON.parse(String(init?.body))).toEqual({ Username: "rider", Pw: "secret" });
      return new Response(JSON.stringify({ AccessToken: "abc", User: { Id: "user-1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new JellyfinClient({ serverUrl: "https://jellyfin.example.com", deviceId: "dev" });
    const result = await client.authenticateByName("rider", "secret");
    expect(result.AccessToken).toBe("abc");
    expect(result.User.Id).toBe("user-1");
  });

  it("requests PlaybackInfo with a transcode-only body", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.EnableDirectPlay).toBe(false);
      expect(body.DeviceProfile.TranscodingProfiles[0].VideoCodec).toBe("h264");
      expect(body.StartTimeTicks).toBe(24_375_000_000);
      return new Response(JSON.stringify({ MediaSources: [], PlaySessionId: "ps" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new JellyfinClient({
      serverUrl: "https://jellyfin.example.com",
      deviceId: "dev",
      accessToken: "tok",
      userId: "user-1",
    });
    const info = await client.playbackInfo("item-1", { quality: "medium", startTimeTicks: 24_375_000_000 });
    expect(info.PlaySessionId).toBe("ps");
  });

  it("requests MediaSegments with repeated includeSegmentTypes params", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe("/MediaSegments/item-1");
      expect(url.searchParams.getAll("includeSegmentTypes")).toEqual([
        "Intro",
        "Outro",
        "Recap",
        "Preview",
        "Commercial",
      ]);
      expect(String(input)).not.toContain("Intro%2COutro");
      return new Response(JSON.stringify({ Items: [{ Type: "Intro", StartTicks: 0, EndTicks: 10 }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new JellyfinClient({
      serverUrl: "https://jellyfin.example.com",
      deviceId: "dev",
      accessToken: "tok",
      userId: "user-1",
    });
    const segments = await client.getMediaSegments("item-1");
    expect(segments).toHaveLength(1);
  });

  it("falls back to an unfiltered MediaSegments request and fails gracefully", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.has("includeSegmentTypes")) {
        return new Response("One or more validation errors occurred.", { status: 400 });
      }
      return new Response("missing", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new JellyfinClient({
      serverUrl: "https://jellyfin.example.com",
      deviceId: "dev",
      accessToken: "tok",
      userId: "user-1",
    });
    await expect(client.getMediaSegments("item-1")).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends keepalive stop and encoding teardown requests", () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new JellyfinClient({
      serverUrl: "https://jellyfin.example.com",
      deviceId: "dev",
      accessToken: "tok",
      userId: "user-1",
    });
    client.reportStoppedKeepalive({
      ItemId: "item-1",
      PlaySessionId: "ps",
      MediaSourceId: "ms",
      PositionTicks: 10,
    });
    client.stopEncodingKeepalive("ps");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[1]?.keepalive).toBe(true);
    expect(fetchMock.mock.calls[1]?.[1]?.keepalive).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/Sessions/Playing/Stopped");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/Videos/ActiveEncodings");
  });
});

