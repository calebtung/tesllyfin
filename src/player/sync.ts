export interface ClockState {
  playing: boolean;
  mediaOrigin: number;
  audioOrigin: number;
  pausedAt: number;
}

export function mediaTimeFromClock(state: ClockState, audioNow: number): number {
  if (!state.playing) return state.pausedAt;
  return state.mediaOrigin + Math.max(0, audioNow - state.audioOrigin);
}

export function audioScheduleTime(
  mediaTimestamp: number,
  mediaOrigin: number,
  audioOrigin: number,
): number {
  return audioOrigin + (mediaTimestamp - mediaOrigin);
}

export function shouldDropVideoFrame(frameTime: number, mediaTime: number, lateThreshold = 0.12): boolean {
  return frameTime < mediaTime - lateThreshold;
}

export function shouldPresentVideoFrame(frameTime: number, mediaTime: number, earlyThreshold = 0.02): boolean {
  return frameTime <= mediaTime + earlyThreshold;
}

export interface BufferHealth {
  videoQueued: number;
  audioQueuedSeconds: number;
  targetVideoFrames: number;
  targetAudioSeconds: number;
}

export function bufferReady(health: BufferHealth): boolean {
  return health.videoQueued >= Math.min(2, health.targetVideoFrames) && health.audioQueuedSeconds >= 0.15;
}

export function shouldPrefetch(health: BufferHealth): boolean {
  return health.videoQueued < health.targetVideoFrames || health.audioQueuedSeconds < health.targetAudioSeconds;
}

export function reconnectDelayMs(attempt: number): number {
  const capped = Math.min(attempt, 6);
  return Math.min(8000, 400 * 2 ** capped);
}
