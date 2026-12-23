import { describe, expect, it } from "vitest";
import {
  audioScheduleTime,
  bufferReady,
  mediaTimeFromClock,
  pauseClock,
  reconnectDelayMs,
  resumeClock,
  shouldDropVideoFrame,
  shouldPrefetch,
  shouldPresentVideoFrame,
} from "../src/player/sync";

describe("A/V sync and buffer logic", () => {
  it("uses the audio clock as master while playing", () => {
    expect(
      mediaTimeFromClock({ playing: true, mediaOrigin: 10, audioOrigin: 2, pausedAt: 0 }, 3.5),
    ).toBeCloseTo(11.5);
    expect(
      mediaTimeFromClock({ playing: false, mediaOrigin: 10, audioOrigin: 2, pausedAt: 12 }, 9),
    ).toBe(12);
  });

  it("schedules audio against the shared origin", () => {
    expect(audioScheduleTime(12, 10, 4)).toBe(6);
  });

  it("drops late frames and presents due frames", () => {
    expect(shouldDropVideoFrame(1.0, 1.2)).toBe(true);
    expect(shouldPresentVideoFrame(1.21, 1.2)).toBe(true);
    expect(shouldPresentVideoFrame(1.4, 1.2)).toBe(false);
  });

  it("reports buffer readiness and prefetch need", () => {
    expect(bufferReady({ videoQueued: 3, audioQueuedSeconds: 0.4, targetVideoFrames: 10, targetAudioSeconds: 4 })).toBe(true);
    expect(shouldPrefetch({ videoQueued: 2, audioQueuedSeconds: 5, targetVideoFrames: 10, targetAudioSeconds: 4 })).toBe(true);
  });

  it("backs off reconnect attempts", () => {
    expect(reconnectDelayMs(0)).toBe(400);
    expect(reconnectDelayMs(10)).toBe(8000);
  });

  it("pauses and resumes from the same media timestamp", () => {
    const playing = resumeClock({ playing: false, mediaOrigin: 0, audioOrigin: 0, pausedAt: 15 }, 4);
    const paused = pauseClock(playing, 6);
    expect(paused.pausedAt).toBeCloseTo(16.95);
    expect(mediaTimeFromClock(paused, 30)).toBeCloseTo(16.95);
    const resumed = resumeClock(paused, 30);
    expect(mediaTimeFromClock(resumed, 31)).toBeCloseTo(17.9);
  });
});
