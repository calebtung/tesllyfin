import {
  EncodedPacketSink,
  HLS_FORMATS,
  Input,
  UrlSource,
  type EncodedPacket,
} from "mediabunny";
import {
  audioScheduleTime,
  bufferReady,
  mediaTimeFromClock,
  reconnectDelayMs,
  shouldDropVideoFrame,
  shouldPrefetch,
  shouldPresentVideoFrame,
  type ClockState,
} from "./sync";

export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "buffering" | "reconnecting" | "ended" | "error";

export interface PlayerEngineOptions {
  canvas: HTMLCanvasElement;
  hlsUrl: string;
  headers?: HeadersInit;
  startOffset?: number;
  onStatus?: (status: PlayerStatus, detail?: string) => void;
  onTime?: (current: number, duration: number) => void;
  onError?: (error: Error) => void;
}

interface QueuedAudio {
  buffer: AudioBuffer;
  timestamp: number;
  duration: number;
}

export class PlayerEngine {
  private canvas: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D;
  private options: PlayerEngineOptions;
  private input: Input | null = null;
  private videoDecoder: VideoDecoder | null = null;
  private audioDecoder: AudioDecoder | null = null;
  private audioCtx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private videoFrames: VideoFrame[] = [];
  private pendingAudio: QueuedAudio[] = [];
  private scheduledSources: AudioBufferSourceNode[] = [];
  private clock: ClockState = { playing: false, mediaOrigin: 0, audioOrigin: 0, pausedAt: 0 };
  private duration = 0;
  private raf = 0;
  private pumpAbort = false;
  private status: PlayerStatus = "idle";
  private volume = 1;
  private reconnectAttempt = 0;
  private videoSink: EncodedPacketSink | null = null;
  private audioSink: EncodedPacketSink | null = null;
  private nextVideoPacket: EncodedPacket | null = null;
  private nextAudioPacket: EncodedPacket | null = null;
  private pumping = false;
  private startOffset: number;

  constructor(options: PlayerEngineOptions) {
    this.options = options;
    this.canvas = options.canvas;
    const ctx = options.canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is required");
    this.ctx2d = ctx;
    this.startOffset = options.startOffset ?? 0;
  }

  get currentTime(): number {
    const audioNow = this.audioCtx?.currentTime ?? 0;
    return this.startOffset + mediaTimeFromClock(this.clock, audioNow);
  }

  getDuration(): number {
    return this.startOffset + this.duration;
  }

  async start(): Promise<void> {
    this.setStatus("loading");
    await this.openPipeline();
    this.clock.pausedAt = 0;
    this.loop();
    await this.waitForBuffer();
    await this.play();
  }

  async play(): Promise<void> {
    if (!this.audioCtx) return;
    if (this.audioCtx.state === "suspended") await this.audioCtx.resume();
    this.clock.mediaOrigin = this.clock.pausedAt;
    this.clock.audioOrigin = this.audioCtx.currentTime + 0.05;
    this.clock.playing = true;
    this.rescheduleAudio();
    this.setStatus("playing");
  }

  pause(): void {
    if (!this.clock.playing) return;
    this.clock.pausedAt = mediaTimeFromClock(this.clock, this.audioCtx?.currentTime ?? 0);
    this.clock.playing = false;
    this.stopScheduledAudio();
    this.setStatus("paused");
  }

  setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    if (this.gain) this.gain.gain.value = this.volume;
  }

  async restartAudio(): Promise<void> {
    if (!this.audioCtx) return;
    try {
      await this.audioCtx.close();
    } catch {
      // ignore
    }
    this.audioCtx = null;
    this.gain = null;
    await this.ensureAudio();
    if (this.clock.playing) {
      const ctx = this.audioCtx as AudioContext | null;
      this.clock.audioOrigin = (ctx?.currentTime ?? 0) + 0.05;
      this.clock.mediaOrigin = this.clock.pausedAt || mediaTimeFromClock({ ...this.clock, playing: true }, 0);
      this.rescheduleAudio();
    }
  }

  async destroy(): Promise<void> {
    this.pumpAbort = true;
    cancelAnimationFrame(this.raf);
    this.stopScheduledAudio();
    this.clearVideoFrames();
    this.pendingAudio = [];
    try {
      this.videoDecoder?.close();
    } catch {
      // ignore
    }
    try {
      this.audioDecoder?.close();
    } catch {
      // ignore
    }
    this.videoDecoder = null;
    this.audioDecoder = null;
    this.input?.dispose();
    this.input = null;
    if (this.audioCtx) {
      await this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    this.setStatus("idle");
  }

  private async openPipeline(): Promise<void> {
    this.pumpAbort = false;
    await this.ensureAudio();
    const source = new UrlSource(this.options.hlsUrl, {
      requestInit: { headers: this.options.headers },
      maxCacheSize: 32 * 1024 * 1024,
      parallelism: 3,
      getRetryDelay: (attempts) => reconnectDelayMs(attempts),
    });
    this.input = new Input({
      source,
      formats: HLS_FORMATS,
    });

    const videoTrack = await this.input.getPrimaryVideoTrack();
    const audioTrack = await this.input.getPrimaryAudioTrack();
    if (!videoTrack) throw new Error("HLS stream has no video track");

    const videoConfig = await videoTrack.getDecoderConfig();
    if (!videoConfig) throw new Error("Could not read H.264 decoder config");
    if (typeof VideoDecoder === "undefined") throw new Error("WebCodecs VideoDecoder is unavailable");

    this.videoDecoder = new VideoDecoder({
      output: (frame) => this.onVideoFrame(frame),
      error: (error) => this.fail(error instanceof Error ? error : new Error(String(error))),
    });
    this.videoDecoder.configure(videoConfig);
    this.videoSink = new EncodedPacketSink(videoTrack);
    this.nextVideoPacket = await this.videoSink.getFirstPacket();

    if (audioTrack && typeof AudioDecoder !== "undefined") {
      const audioConfig = await audioTrack.getDecoderConfig();
      if (audioConfig) {
        this.audioDecoder = new AudioDecoder({
          output: (data) => this.onAudioData(data),
          error: (error) => this.fail(error instanceof Error ? error : new Error(String(error))),
        });
        this.audioDecoder.configure(audioConfig);
        this.audioSink = new EncodedPacketSink(audioTrack);
        this.nextAudioPacket = await this.audioSink.getFirstPacket();
      }
    }

    const metaDuration = await videoTrack.getDurationFromMetadata({ skipLiveWait: true }).catch(() => null);
    this.duration = metaDuration ?? (await videoTrack.computeDuration({ skipLiveWait: true }).catch(() => 0));
    void this.pump();
  }

  private async ensureAudio(): Promise<void> {
    if (this.audioCtx) return;
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.audioCtx = new Ctor();
    this.gain = this.audioCtx.createGain();
    this.gain.gain.value = this.volume;
    this.gain.connect(this.audioCtx.destination);
    if (this.audioCtx.state === "suspended") {
      await this.audioCtx.resume().catch(() => undefined);
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.pumpAbort) {
        const health = {
          videoQueued: this.videoFrames.length,
          audioQueuedSeconds: this.queuedAudioSeconds(),
          targetVideoFrames: 10,
          targetAudioSeconds: 4,
        };
        if (!shouldPrefetch(health) && (this.videoDecoder?.decodeQueueSize ?? 0) > 6) {
          await sleep(20);
          continue;
        }
        const progressed = await this.decodeNext();
        if (!progressed) {
          if (!this.nextVideoPacket && !this.nextAudioPacket) {
            this.setStatus(this.clock.playing ? "ended" : this.status);
            break;
          }
          await sleep(40);
        }
      }
    } catch (error) {
      if (this.pumpAbort) return;
      await this.handleNetworkDrop(error);
    } finally {
      this.pumping = false;
    }
  }

  private async decodeNext(): Promise<boolean> {
    let progressed = false;
    if (this.nextVideoPacket && this.videoDecoder && this.videoDecoder.state === "configured") {
      if (this.videoDecoder.decodeQueueSize < 8) {
        this.videoDecoder.decode(this.nextVideoPacket.toEncodedVideoChunk());
        this.nextVideoPacket = this.videoSink ? await this.videoSink.getNextPacket(this.nextVideoPacket) : null;
        progressed = true;
      }
    }
    if (this.nextAudioPacket && this.audioDecoder && this.audioDecoder.state === "configured") {
      if (this.audioDecoder.decodeQueueSize < 12) {
        this.audioDecoder.decode(this.nextAudioPacket.toEncodedAudioChunk());
        this.nextAudioPacket = this.audioSink ? await this.audioSink.getNextPacket(this.nextAudioPacket) : null;
        progressed = true;
      }
    }
    return progressed;
  }

  private onVideoFrame(frame: VideoFrame): void {
    this.videoFrames.push(frame);
    this.videoFrames.sort((a, b) => a.timestamp - b.timestamp);
    if (this.videoFrames.length > 24) {
      const extra = this.videoFrames.shift();
      extra?.close();
    }
  }

  private onAudioData(data: AudioData): void {
    try {
      if (!this.audioCtx) {
        data.close();
        return;
      }
      const channels = data.numberOfChannels;
      const frames = data.numberOfFrames;
      const sampleRate = data.sampleRate;
      const buffer = this.audioCtx.createBuffer(channels, frames, sampleRate);
      for (let channel = 0; channel < channels; channel += 1) {
        const plane = new Float32Array(frames);
        data.copyTo(plane, { planeIndex: channel, format: "f32-planar" });
        buffer.copyToChannel(plane, channel);
      }
      const timestamp = data.timestamp / 1_000_000;
      const duration = data.duration ? data.duration / 1_000_000 : frames / sampleRate;
      this.pendingAudio.push({ buffer, timestamp, duration });
      if (this.clock.playing) this.scheduleAudioChunk(this.pendingAudio[this.pendingAudio.length - 1]);
    } catch {
      // Some browsers reject planar copy; drop the sample rather than crash playback.
    } finally {
      data.close();
    }
  }

  private scheduleAudioChunk(chunk: QueuedAudio | undefined): void {
    if (!chunk || !this.audioCtx || !this.gain || !this.clock.playing) return;
    const when = audioScheduleTime(chunk.timestamp, this.clock.mediaOrigin, this.clock.audioOrigin);
    if (when + chunk.duration < this.audioCtx.currentTime) return;
    const source = this.audioCtx.createBufferSource();
    source.buffer = chunk.buffer;
    source.connect(this.gain);
    source.start(Math.max(when, this.audioCtx.currentTime));
    this.scheduledSources.push(source);
    source.onended = () => {
      this.scheduledSources = this.scheduledSources.filter((node) => node !== source);
    };
  }

  private rescheduleAudio(): void {
    this.stopScheduledAudio();
    const mediaNow = this.clock.mediaOrigin;
    for (const chunk of this.pendingAudio) {
      if (chunk.timestamp + chunk.duration >= mediaNow - 0.05) {
        this.scheduleAudioChunk(chunk);
      }
    }
  }

  private stopScheduledAudio(): void {
    for (const source of this.scheduledSources) {
      try {
        source.stop();
      } catch {
        // already stopped
      }
    }
    this.scheduledSources = [];
  }

  private queuedAudioSeconds(): number {
    if (this.pendingAudio.length === 0) return 0;
    const last = this.pendingAudio[this.pendingAudio.length - 1];
    const mediaNow = mediaTimeFromClock(this.clock, this.audioCtx?.currentTime ?? 0);
    return Math.max(0, last.timestamp + last.duration - mediaNow);
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    const mediaNow = mediaTimeFromClock(this.clock, this.audioCtx?.currentTime ?? 0);
    this.presentVideo(mediaNow);
    this.options.onTime?.(this.startOffset + mediaNow, this.getDuration());
    if (this.clock.playing && this.videoFrames.length === 0 && this.nextVideoPacket) {
      if (this.status === "playing") this.setStatus("buffering");
    } else if (this.status === "buffering" && this.videoFrames.length > 0) {
      this.setStatus(this.clock.playing ? "playing" : "paused");
    }
    this.trimAudio(mediaNow);
  };

  private presentVideo(mediaNow: number): void {
    while (this.videoFrames.length > 0) {
      const frame = this.videoFrames[0];
      const frameTime = frame.timestamp / 1_000_000;
      if (shouldDropVideoFrame(frameTime, mediaNow) && this.videoFrames.length > 1) {
        this.videoFrames.shift();
        frame.close();
        continue;
      }
      if (!shouldPresentVideoFrame(frameTime, mediaNow)) break;
      this.videoFrames.shift();
      this.drawFrame(frame);
      frame.close();
      break;
    }
  }

  private drawFrame(frame: VideoFrame): void {
    const width = frame.displayWidth || frame.codedWidth;
    const height = frame.displayHeight || frame.codedHeight;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.ctx2d.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
  }

  private trimAudio(mediaNow: number): void {
    this.pendingAudio = this.pendingAudio.filter((chunk) => chunk.timestamp + chunk.duration >= mediaNow - 1.5);
  }

  private async waitForBuffer(): Promise<void> {
    const started = Date.now();
    while (!this.pumpAbort && Date.now() - started < 15000) {
      if (
        bufferReady({
          videoQueued: this.videoFrames.length,
          audioQueuedSeconds: this.queuedAudioSeconds() || (this.audioDecoder ? 0 : 1),
          targetVideoFrames: 10,
          targetAudioSeconds: 4,
        })
      ) {
        return;
      }
      await sleep(50);
    }
  }

  private async handleNetworkDrop(error: unknown): Promise<void> {
    this.reconnectAttempt += 1;
    this.setStatus("reconnecting", "Waiting to reconnect...");
    const delay = reconnectDelayMs(this.reconnectAttempt);
    await sleep(delay);
    if (this.pumpAbort) return;
    try {
      const resumeAt = mediaTimeFromClock(this.clock, this.audioCtx?.currentTime ?? 0);
      this.clock.pausedAt = resumeAt;
      await this.reopenFrom(resumeAt);
      this.reconnectAttempt = 0;
      if (this.clock.playing) await this.play();
      else this.setStatus("paused");
      void this.pump();
    } catch {
      if (!this.pumpAbort) void this.handleNetworkDrop(error);
    }
  }

  private async reopenFrom(seconds: number): Promise<void> {
    this.clearVideoFrames();
    this.pendingAudio = [];
    this.input?.dispose();
    this.input = null;
    try {
      this.videoDecoder?.close();
    } catch {
      // ignore
    }
    try {
      this.audioDecoder?.close();
    } catch {
      // ignore
    }
    this.videoDecoder = null;
    this.audioDecoder = null;
    await this.openPipeline();
    if (seconds > 0.25 && this.videoSink) {
      const key = await this.videoSink.getKeyPacket(seconds);
      if (key) this.nextVideoPacket = key;
    }
    if (seconds > 0.25 && this.audioSink) {
      const packet = await this.audioSink.getPacket(seconds);
      if (packet) this.nextAudioPacket = packet;
    }
  }

  private clearVideoFrames(): void {
    for (const frame of this.videoFrames) frame.close();
    this.videoFrames = [];
  }

  private setStatus(status: PlayerStatus, detail?: string): void {
    this.status = status;
    this.options.onStatus?.(status, detail);
  }

  private fail(error: Error): void {
    this.setStatus("error", error.message);
    this.options.onError?.(error);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
