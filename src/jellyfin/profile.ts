export type QualityId = "auto" | "low" | "medium" | "high" | "ultra";

export interface QualityTier {
  id: QualityId;
  label: string;
  bitrate: number;
  maxWidth: number;
  maxHeight: number;
}

export const QUALITY_TIERS: QualityTier[] = [
  { id: "auto", label: "Auto", bitrate: 1_500_000, maxWidth: 1280, maxHeight: 720 },
  { id: "low", label: "Low (~0.7 Mbps)", bitrate: 700_000, maxWidth: 854, maxHeight: 480 },
  { id: "medium", label: "Medium (~1.5 Mbps)", bitrate: 1_500_000, maxWidth: 1280, maxHeight: 720 },
  { id: "high", label: "High (~3 Mbps)", bitrate: 3_000_000, maxWidth: 1920, maxHeight: 1080 },
  { id: "ultra", label: "Ultra (~5.5 Mbps)", bitrate: 5_500_000, maxWidth: 1920, maxHeight: 1080 },
];

export function resolveQuality(id: string | null | undefined): QualityTier {
  return QUALITY_TIERS.find((tier) => tier.id === id) ?? QUALITY_TIERS[2];
}

export interface PlaybackProfileOptions {
  quality: QualityId;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  burnInSubtitles?: boolean;
  startTimeTicks?: number;
  mediaSourceId?: string;
}

export function buildDeviceProfile(quality: QualityId) {
  const tier = resolveQuality(quality === "auto" ? "medium" : quality);
  return {
    Name: "Tesllyfin Tesla Browser",
    MaxStreamingBitrate: tier.bitrate,
    MaxStaticBitrate: tier.bitrate,
    MusicStreamingTranscodingBitrate: 192_000,
    DirectPlayProfiles: [],
    TranscodingProfiles: [
      {
        Container: "ts",
        Type: "Video",
        VideoCodec: "h264",
        AudioCodec: "aac",
        Protocol: "hls",
        Context: "Streaming",
        MaxAudioChannels: "2",
        MinSegments: 2,
        BreakOnNonKeyFrames: true,
        EnableSubtitlesInManifest: false,
      },
    ],
    ContainerProfiles: [],
    CodecProfiles: [
      {
        Type: "Video",
        Codec: "h264",
        Conditions: [
          {
            Condition: "LessThanEqual",
            Property: "Width",
            Value: String(tier.maxWidth),
            IsRequired: false,
          },
          {
            Condition: "LessThanEqual",
            Property: "Height",
            Value: String(tier.maxHeight),
            IsRequired: false,
          },
          {
            Condition: "LessThanEqual",
            Property: "VideoBitrate",
            Value: String(tier.bitrate),
            IsRequired: false,
          },
        ],
      },
      {
        Type: "VideoAudio",
        Codec: "aac",
        Conditions: [
          {
            Condition: "LessThanEqual",
            Property: "AudioChannels",
            Value: "2",
            IsRequired: false,
          },
        ],
      },
    ],
    SubtitleProfiles: [
      { Format: "vtt", Method: "External" },
      { Format: "webvtt", Method: "External" },
      { Format: "srt", Method: "External" },
      { Format: "subrip", Method: "External" },
      { Format: "ass", Method: "Encode" },
      { Format: "ssa", Method: "Encode" },
      { Format: "pgssub", Method: "Encode" },
      { Format: "dvdsub", Method: "Encode" },
      { Format: "dvbsub", Method: "Encode" },
    ],
  };
}

export function buildPlaybackInfoBody(options: PlaybackProfileOptions) {
  const quality = options.quality === "auto" ? "medium" : options.quality;
  const tier = resolveQuality(quality);
  const body: Record<string, unknown> = {
    DeviceProfile: buildDeviceProfile(options.quality),
    MaxStreamingBitrate: tier.bitrate,
    StartTimeTicks: options.startTimeTicks ?? 0,
    EnableDirectPlay: false,
    EnableDirectStream: false,
    EnableTranscoding: true,
    AllowVideoStreamCopy: false,
    AllowAudioStreamCopy: false,
    AutoOpenLiveStream: true,
  };
  if (options.mediaSourceId) body.MediaSourceId = options.mediaSourceId;
  if (options.audioStreamIndex != null) body.AudioStreamIndex = options.audioStreamIndex;
  if (options.subtitleStreamIndex != null && options.subtitleStreamIndex >= 0) {
    body.SubtitleStreamIndex = options.subtitleStreamIndex;
    if (options.burnInSubtitles) body.SubtitleMethod = "Encode";
  }
  return body;
}

export function isImageSubtitle(codec: string | undefined, isText?: boolean): boolean {
  if (isText === true) return false;
  const value = (codec ?? "").toLowerCase();
  return ["pgssub", "pgs", "dvdsub", "dvd_subtitle", "dvbsub", "vobsub", "xsub"].some((name) =>
    value.includes(name),
  );
}
