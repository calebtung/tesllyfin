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
    const info = await client.playbackInfo("item-1", { quality: "medium" });
    expect(info.PlaySessionId).toBe("ps");
  });
});
