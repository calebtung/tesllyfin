import { describe, expect, it } from "vitest";
import { cueAtTime, parseVtt } from "../src/player/vtt";

const SAMPLE = `WEBVTT

1
00:00:01.000 --> 00:00:04.000
Hello <b>cabin</b>

00:01:02.500 --> 00:01:05.000 align:middle
Second line
still here
`;

describe("VTT parser", () => {
  it("parses cues and strips tags", () => {
    const cues = parseVtt(SAMPLE);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({ start: 1, end: 4, text: "Hello cabin" });
    expect(cues[1].text).toBe("Second line\nstill here");
    expect(cues[1].start).toBeCloseTo(62.5);
  });

  it("finds the active cue", () => {
    const cues = parseVtt(SAMPLE);
    expect(cueAtTime(cues, 2)?.text).toBe("Hello cabin");
    expect(cueAtTime(cues, 4.5)).toBeNull();
  });
});
