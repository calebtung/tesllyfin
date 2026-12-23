import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSeekDebouncer,
  displayTimeFromPacket,
  hlsSegmentIndex,
  packetTimeForSeek,
  resolveDisplayDuration,
  sanitizeHlsRequestUrl,
  secondsToSlider,
  skipBy,
  SKIP_SECONDS,
  sliderToSeconds,
  stripStartTimeTicks,
} from "../src/player/seek";
import { pauseClock, resumeClock, seekClock, mediaTimeFromClock } from "../src/player/sync";
import { PlaybackSession } from "../src/player/session";

afterEach(() => {
  vi.useRealTimers();
});

describe("timeline seeking", () => {
  it("maps the range slider onto the full item duration", () => {
    expect(sliderToSeconds(500, 4875)).toBeCloseTo(2437.5);
    expect(secondsToSlider(2437.5, 4875)).toBe(500);
    expect(SKIP_SECONDS).toBe(10);
    expect(skipBy(40, SKIP_SECONDS, 4875)).toBe(50);
    expect(skipBy(5, -SKIP_SECONDS, 4875)).toBe(0);
  });

  it("keeps the full RunTimeTicks duration after a startTimeTicks seek", () => {
    const itemRuntime = 81 * 60 + 15;
    const partialTranscodeDuration = 34;
    expect(resolveDisplayDuration(itemRuntime, partialTranscodeDuration)).toBe(itemRuntime);
    expect(resolveDisplayDuration(itemRuntime, itemRuntime + 34)).toBe(itemRuntime);
  });

  it("seeks to the matching HLS segment instead of segment 0", () => {
    expect(hlsSegmentIndex(0)).toBe(0);
    expect(hlsSegmentIndex(3)).toBe(1);
    expect(hlsSegmentIndex(2437.5, 3)).toBe(812);
    expect(packetTimeForSeek(2437.5, 10)).toBeCloseTo(2447.5);
    expect(displayTimeFromPacket(2447.5, 10)).toBeCloseTo(2437.5);
  });

  it("strips StartTimeTicks from HLS segment URLs", () => {
    const url = "https://jellyfin.example.com/videos/1/hls1/main/812.ts?PlaySessionId=abc&StartTimeTicks=24375000000&runtimeTicks=1";
    expect(stripStartTimeTicks(url)).not.toMatch(/StartTimeTicks/i);
    expect(sanitizeHlsRequestUrl(url)).toContain("812.ts");
    expect(sanitizeHlsRequestUrl(url)).not.toMatch(/StartTimeTicks/i);
    expect(sanitizeHlsRequestUrl("https://jellyfin.example.com/videos/1/main.m3u8?StartTimeTicks=1")).toContain(
      "StartTimeTicks=1",
    );
  });

  it("debounces rapid slider commits into a single seek", () => {
    vi.useFakeTimers();
    const debouncer = createSeekDebouncer(180);
    const runs: number[] = [];
    debouncer.schedule(100, (target) => runs.push(target));
    debouncer.schedule(200, (target) => runs.push(target));
    debouncer.schedule(2437.5, (target) => runs.push(target));
    vi.advanceTimersByTime(179);
    expect(runs).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(runs).toEqual([2437.5]);
  });

  it("cancels an in-flight seek generation so stale callbacks cannot restart playback", () => {
    vi.useFakeTimers();
    const debouncer = createSeekDebouncer(180);
    const runs: number[] = [];
    const first = debouncer.schedule(500, (target) => runs.push(target));
    debouncer.cancel();
    vi.advanceTimersByTime(200);
    expect(debouncer.isCurrent(first)).toBe(false);
    expect(runs).toEqual([]);
  });
});

describe("pause and resume clock", () => {
  it("freezes the media clock at the paused timestamp", () => {
    const playing = resumeClock(seekClock(42), 10);
    expect(mediaTimeFromClock(playing, 12)).toBeCloseTo(43.95);
    const paused = pauseClock(playing, 12);
    expect(paused.playing).toBe(false);
    expect(mediaTimeFromClock(paused, 20)).toBeCloseTo(paused.pausedAt);
    const resumed = resumeClock(paused, 20);
    expect(resumed.playing).toBe(true);
    expect(mediaTimeFromClock(resumed, 20.05)).toBeCloseTo(paused.pausedAt);
  });
});

describe("playback session cancellation", () => {
  it("supersedes in-flight loads and closes cleanly on teardown", () => {
    const session = new PlaybackSession();
    const first = session.begin();
    const second = session.begin();
    expect(session.isCurrent(first.generation)).toBe(false);
    expect(first.signal.aborted).toBe(true);
    expect(session.isCurrent(second.generation)).toBe(true);
    session.close();
    expect(session.isClosed).toBe(true);
    expect(session.isCurrent(second.generation)).toBe(false);
    expect(second.signal.aborted).toBe(true);
  });
});
