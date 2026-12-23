import { describe, expect, it } from "vitest";
import { applyQuery, formatTime, joinUrl, secondsToTicks, ticksToSeconds, validateServerUrl, withApiKey } from "../src/url";

describe("validateServerUrl", () => {
  it("accepts https URLs and strips trailing slashes", () => {
    expect(validateServerUrl("https://jellyfin.example.com/")).toEqual({
      ok: true,
      url: "https://jellyfin.example.com",
    });
  });

  it("adds https when the scheme is omitted", () => {
    expect(validateServerUrl("jellyfin.example.com/media")).toEqual({
      ok: true,
      url: "https://jellyfin.example.com/media",
    });
  });

  it("rejects http with a clear error", () => {
    const result = validateServerUrl("http://jellyfin.local:8096");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/HTTPS/i);
  });

  it("rejects empty input", () => {
    expect(validateServerUrl("   ").ok).toBe(false);
  });
});

describe("url helpers", () => {
  it("joins paths and appends api keys", () => {
    expect(joinUrl("https://media.example.com/", "/System/Info/Public")).toBe(
      "https://media.example.com/System/Info/Public",
    );
    expect(withApiKey("https://media.example.com/Videos/1/master.m3u8", "abc")).toContain("api_key=abc");
  });

  it("converts ticks and formats time", () => {
    expect(ticksToSeconds(10_000_000)).toBe(1);
    expect(secondsToTicks(1.5)).toBe(15_000_000);
    expect(formatTime(75)).toBe("1:15");
    expect(formatTime(3661)).toBe("1:01:01");
  });

  it("appends repeated query parameters for ASP.NET array binding", () => {
    const url = applyQuery(new URL("https://jellyfin.example.com/MediaSegments/1"), {
      includeSegmentTypes: ["Intro", "Outro"],
    });
    expect(url.searchParams.getAll("includeSegmentTypes")).toEqual(["Intro", "Outro"]);
  });
});
