import { afterEach, describe, expect, it, vi } from "vitest";
import { JellyfinClient } from "../src/jellyfin/client";
import { PageExitTeardown, type ActivePlaybackExit } from "../src/player/exit";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(): Response {
  return new Response(null, { status: 204 });
}

function createClient(): JellyfinClient {
  return new JellyfinClient({
    serverUrl: "https://jellyfin.example.com",
    deviceId: "tesla-device",
    accessToken: "tok",
    userId: "user-1",
  });
}

function activeSession(overrides: Partial<ActivePlaybackExit> = {}): ActivePlaybackExit {
  return {
    demo: false,
    itemId: "item-1",
    mediaSourceId: "source-1",
    playSessionId: "play-1",
    positionTicks: 24_375_000_000,
    ...overrides,
  };
}

describe("pagehide playback teardown", () => {
  it("sends both keepalive stop requests once with the current position ticks", () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse());
    vi.stubGlobal("fetch", fetchMock);
    const target = new EventTarget();
    let ticks = 12_000_000_000;
    const teardown = new PageExitTeardown({
      client: createClient(),
      target,
      getSession: () => activeSession({ positionTicks: ticks }),
    });
    teardown.attach();

    ticks = 48_750_000_000;
    target.dispatchEvent(new Event("pagehide"));
    target.dispatchEvent(new Event("pagehide"));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const stopped = fetchMock.mock.calls[0];
    expect(String(stopped[0])).toBe("https://jellyfin.example.com/Sessions/Playing/Stopped");
    expect(stopped[1]?.method).toBe("POST");
    expect(stopped[1]?.keepalive).toBe(true);
    expect(JSON.parse(String(stopped[1]?.body))).toMatchObject({
      ItemId: "item-1",
      MediaSourceId: "source-1",
      PlaySessionId: "play-1",
      PositionTicks: 48_750_000_000,
    });

    const encodings = fetchMock.mock.calls[1];
    const encodingsUrl = new URL(String(encodings[0]));
    expect(encodingsUrl.pathname).toBe("/Videos/ActiveEncodings");
    expect(encodingsUrl.searchParams.get("deviceId")).toBe("tesla-device");
    expect(encodingsUrl.searchParams.get("playSessionId")).toBe("play-1");
    expect(encodings[1]?.method).toBe("DELETE");
    expect(encodings[1]?.keepalive).toBe(true);
    expect(teardown.isStopped).toBe(true);
    expect(teardown.isAttached).toBe(false);
  });

  it("does not notify Jellyfin for demo playback", () => {
    const fetchMock = vi.fn(async () => jsonResponse());
    vi.stubGlobal("fetch", fetchMock);
    const target = new EventTarget();
    const teardown = new PageExitTeardown({
      client: createClient(),
      target,
      getSession: () => activeSession({ demo: true }),
    });
    teardown.attach();
    target.dispatchEvent(new Event("pagehide"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(teardown.isStopped).toBe(false);
  });

  it("does not send duplicate requests after normal teardown", () => {
    const fetchMock = vi.fn(async () => jsonResponse());
    vi.stubGlobal("fetch", fetchMock);
    const target = new EventTarget();
    const teardown = new PageExitTeardown({
      client: createClient(),
      target,
      getSession: () => activeSession(),
    });
    teardown.attach();
    teardown.markStopped();
    target.dispatchEvent(new Event("pagehide"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(teardown.isAttached).toBe(false);
    expect(teardown.isStopped).toBe(true);
  });
});
