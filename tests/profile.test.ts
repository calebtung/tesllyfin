import { describe, expect, it } from "vitest";
import { buildDeviceProfile, buildPlaybackInfoBody, isImageSubtitle, resolveQuality } from "../src/jellyfin/profile";

describe("playback profile builder", () => {
  it("disables direct play and forces h264/aac HLS", () => {
    const profile = buildDeviceProfile("medium");
    expect(profile.DirectPlayProfiles).toEqual([]);
    expect(profile.TranscodingProfiles[0]).toMatchObject({
      Container: "ts",
      Protocol: "hls",
      VideoCodec: "h264",
      AudioCodec: "aac",
      MaxAudioChannels: "2",
    });
    expect(profile.MaxStreamingBitrate).toBe(1_500_000);
  });

  it("applies quality caps", () => {
    expect(resolveQuality("low").bitrate).toBe(700_000);
    expect(resolveQuality("ultra").maxHeight).toBe(1080);
    expect(buildPlaybackInfoBody({ quality: "high" }).MaxStreamingBitrate).toBe(3_000_000);
    expect(buildPlaybackInfoBody({ quality: "auto" }).EnableDirectPlay).toBe(false);
  });

  it("requests subtitle burn-in when asked", () => {
    const body = buildPlaybackInfoBody({
      quality: "medium",
      subtitleStreamIndex: 3,
      burnInSubtitles: true,
    });
    expect(body.SubtitleStreamIndex).toBe(3);
    expect(body.SubtitleMethod).toBe("Encode");
  });

  it("detects image subtitle codecs", () => {
    expect(isImageSubtitle("PGSSUB")).toBe(true);
    expect(isImageSubtitle("dvdsub")).toBe(true);
    expect(isImageSubtitle("srt", true)).toBe(false);
  });
});
