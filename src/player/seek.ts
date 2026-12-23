export const DEFAULT_HLS_SEGMENT_SECONDS = 3;
export const SEEK_DEBOUNCE_MS = 180;
export const SKIP_SECONDS = 30;

export function clampTime(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds)) return 0;
  const max = Number.isFinite(duration) && duration > 0 ? duration : Math.max(0, seconds);
  return Math.max(0, Math.min(max, seconds));
}

export function sliderToSeconds(sliderValue: number, duration: number): number {
  const dur = duration > 0 ? duration : 1;
  return clampTime((Number(sliderValue) / 1000) * dur, dur);
}

export function secondsToSlider(seconds: number, duration: number): number {
  const dur = duration > 0 ? duration : 1;
  return Math.round((clampTime(seconds, dur) / dur) * 1000);
}

export function skipBy(current: number, delta: number, duration: number): number {
  return clampTime(current + delta, duration);
}

/** Full item runtime always wins over a partial HLS/transcode duration. */
export function resolveDisplayDuration(itemRuntimeSeconds: number, streamDurationSeconds = 0): number {
  if (Number.isFinite(itemRuntimeSeconds) && itemRuntimeSeconds > 0) return itemRuntimeSeconds;
  if (Number.isFinite(streamDurationSeconds) && streamDurationSeconds > 0) return streamDurationSeconds;
  return 0;
}

export function packetTimeForSeek(displaySeconds: number, streamOrigin: number): number {
  return Math.max(0, displaySeconds) + (Number.isFinite(streamOrigin) ? streamOrigin : 0);
}

export function displayTimeFromPacket(packetTime: number, streamOrigin: number): number {
  return Math.max(0, packetTime - (Number.isFinite(streamOrigin) ? streamOrigin : 0));
}

export function hlsSegmentIndex(seconds: number, segmentDuration = DEFAULT_HLS_SEGMENT_SECONDS): number {
  const length = segmentDuration > 0 ? segmentDuration : DEFAULT_HLS_SEGMENT_SECONDS;
  return Math.max(0, Math.floor(Math.max(0, seconds) / length));
}

export function hlsSegmentStart(seconds: number, segmentDuration = DEFAULT_HLS_SEGMENT_SECONDS): number {
  return hlsSegmentIndex(seconds, segmentDuration) * (segmentDuration > 0 ? segmentDuration : DEFAULT_HLS_SEGMENT_SECONDS);
}

export function stripStartTimeTicks(url: string): string {
  try {
    const parsed = new URL(url, "https://tesllyfin.local");
    parsed.searchParams.delete("StartTimeTicks");
    parsed.searchParams.delete("startTimeTicks");
    if (url.startsWith("http://") || url.startsWith("https://")) return parsed.toString();
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url.replace(/([?&])StartTimeTicks=[^&]*&?/gi, "$1").replace(/[?&]$/, "");
  }
}

export function isHlsSegmentUrl(url: string): boolean {
  try {
    const path = new URL(url, "https://tesllyfin.local").pathname.toLowerCase();
    return path.endsWith(".ts") || path.endsWith(".m4s") || path.endsWith(".mp4") || path.endsWith(".aac");
  } catch {
    return /\.(ts|m4s|mp4|aac)(\?|$)/i.test(url);
  }
}

export function sanitizeHlsRequestUrl(url: string): string {
  return isHlsSegmentUrl(url) ? stripStartTimeTicks(url) : url;
}

export interface SeekDebouncer {
  generation: number;
  schedule(targetSeconds: number, run: (targetSeconds: number, generation: number) => void): number;
  cancel(): void;
  isCurrent(generation: number): boolean;
}

export function createSeekDebouncer(delayMs = SEEK_DEBOUNCE_MS): SeekDebouncer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  return {
    get generation() {
      return generation;
    },
    schedule(targetSeconds, run) {
      generation += 1;
      const current = generation;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (current === generation) run(targetSeconds, current);
      }, delayMs);
      return current;
    },
    cancel() {
      generation += 1;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    isCurrent(id) {
      return id === generation;
    },
  };
}
