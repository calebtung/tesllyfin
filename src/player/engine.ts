import {
  EncodedPacketSink,
  HLS_FORMATS,
  Input,
  UrlSource,
  type EncodedPacket,
} from "mediabunny";
import { packetTimeForSeek, sanitizeHlsRequestUrl } from "./seek";
import {
  audioScheduleTime,
  bufferReady,
  mediaTimeFromClock,
  pauseClock,
  reconnectDelayMs,
  resumeClock,
  seekClock,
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
  durationHint?: number;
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
  private durationHint: number;
  private raf = 0;
  private pumpAbort = false;
  private destroyed = false;
  private status: PlayerStatus = "idle";
  private volume = 1;
  private reconnectAttempt = 0;
  private videoSink: EncodedPacketSink | null = null;
  private audioSink: EncodedPacketSink | null = null;
  private nextVideoPacket: EncodedPacket | null = null;
  private nextAudioPacket: EncodedPacket | null = null;
  private pumping = false;
  private startOffset: number;
  private streamOrigin = 0;
  private pipelineGeneration = 0;
  private seekChain: Promise<void> = Promise.resolve();
  private presentedFrame = false;
  private videoConfig: VideoDecoderConfig | null = null;
  private audioConfig: AudioDecoderConfig | null = null;
  private wantPlaying = false;

  constructor(options: PlayerEngineOptions) {
    this.options = options;
    this.canvas = options.canvas;
    const ctx = options.canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D is required");
    this.ctx2d = ctx;
    this.startOffset = options.startOffset ?? 0;
    this.durationHint = options.durationHint ?? 0;
  }

  get currentTime(): number {
    const audioNow = this.audioCtx?.currentTime ?? 0;
    return Math.max(0, mediaTimeFromClock(this.clock, audioNow) - this.streamOrigin);
  }

  getDuration(): number {
    if (this.durationHint > 0) return this.durationHint;
    return this.duration;
  }

  get paused(): boolean {
    return !this.clock.playing;
  }

  async start(): Promise<void> {
    this.wantPlaying = true;
    this.setStatus("loading");
    await this.openPipeline();
    if (this.startOffset > 0.05) {
      await this.seekPackets(packetTimeForSeek(this.startOffset, this.streamOrigin));
      this.clock = seekClock(packetTimeForSeek(this.startOffset, this.streamOrigin));
    } else {
      this.clock = seekClock(this.streamOrigin);
    }
    this.loop();
    this.pumpAbort = false;
    void this.pump();
    await this.waitForBuffer();
    if (this.destroyed) return;
    if (this.wantPlaying) await this.play();
    else this.pause();
  }

  async play(): Promise<void> {
    this.wantPlaying = true;
    if (!this.audioCtx) return;
    if (this.audioCtx.state === "suspended") {
      await Promise.race([this.audioCtx.resume().catch(() => undefined), sleep(300)]);
    }
    const audioNow = this.audioCtx.currentTime;
    this.clock = resumeClock(this.clock, audioNow);
    this.rescheduleAudio();
    this.setStatus("playing");
  }

  pause(): void {
    this.wantPlaying = false;
    if (!this.clock.playing && this.status === "paused") {
      void this.audioCtx?.suspend().catch(() => undefined);
      return;
    }
    this.clock = pauseClock(this.clock, this.audioCtx?.currentTime ?? 0);
    this.stopScheduledAudio();
    void this.audioCtx?.suspend().catch(() => undefined);
    this.setStatus("paused");
  }

  async seek(seconds: number): Promise<void> {
    const target = Math.max(0, seconds);
    this.seekChain = this.seekChain.then(() => this.seekInternal(target, this.wantPlaying || this.clock.playing));
    await this.seekChain;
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
      this.clock = resumeClock({ ...this.clock, pausedAt: this.clock.pausedAt || mediaTimeFromClock({ ...this.clock, playing: true }, 0) }, ctx?.currentTime ?? 0);
      this.rescheduleAudio();
    }
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    this.wantPlaying = false;
    this.pipelineGeneration += 1;
    this.pumpAbort = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.stopScheduledAudio();
    this.clearVideoFrames();
    this.pendingAudio = [];
    this.closeDecoders();
    this.input?.dispose();
    this.input = null;
    if (this.audioCtx) {
      await this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    this.setStatus("idle");
  }

  private async seekInternal(seconds: number, resumePlayback: boolean): Promise<void> {
    if (this.destroyed) return;
    const generation = ++this.pipelineGeneration;
    this.pumpAbort = true;
    await this.waitForPumpIdle();
    if (this.destroyed || generation !== this.pipelineGeneration) return;

    this.setStatus("buffering");
    this.stopScheduledAudio();
    this.clearVideoFrames();
    this.pendingAudio = [];
    this.presentedFrame = false;
    this.closeDecoders();
    await this.configureDecoders();
    if (this.destroyed || generation !== this.pipelineGeneration) return;

    const packetTime = packetTimeForSeek(seconds, this.streamOrigin);
    await this.seekPackets(packetTime);
    this.clock = seekClock(packetTime);
    this.pumpAbort = false;
    void this.pump();
    await this.waitForBuffer();
    if (this.destroyed || generation !== this.pipelineGeneration) return;
    if (resumePlayback) await this.play();
    else this.pause();
  }

  private async openPipeline(): Promise<void> {
    this.pumpAbort = false;
    await this.ensureAudio();
    const source = new UrlSource(this.options.hlsUrl, {
      requestInit: { headers: this.options.headers },
      maxCacheSize: 32 * 1024 * 1024,
      parallelism: 3,
      getRetryDelay: (attempts) => reconnectDelayMs(attempts),
      fetchFn: (input, init) => {
        const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const cleaned = sanitizeHlsRequestUrl(raw);
        if (typeof Request !== "undefined" && input instanceof Request) {
          return fetch(new Request(cleaned, input), init);
        }
        return fetch(cleaned, init);
      },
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
    this.videoConfig = videoConfig;
    this.videoSink = new EncodedPacketSink(videoTrack);

    if (audioTrack && typeof AudioDecoder !== "undefined") {
      const audioConfig = await audioTrack.getDecoderConfig();
      if (audioConfig) {
        this.audioConfig = audioConfig;
        this.audioSink = new EncodedPacketSink(audioTrack);
      }
    }

    await this.configureDecoders();

    const firstTimestamp = await this.input.getFirstTimestamp().catch(() => 0);
    this.streamOrigin = Number.isFinite(firstTimestamp) ? firstTimestamp : 0;

    if (this.startOffset > 0.05) {
      await this.seekPackets(packetTimeForSeek(this.startOffset, this.streamOrigin));
    } else {
      this.nextVideoPacket = await this.videoSink.getFirstPacket();
      this.nextAudioPacket = this.audioSink ? await this.audioSink.getFirstPacket() : null;
    }
    if (this.nextVideoPacket) {
      this.streamOrigin = Math.min(this.streamOrigin, this.nextVideoPacket.timestamp);
    }

    const metaDuration = await videoTrack.getDurationFromMetadata({ skipLiveWait: true }).catch(() => null);
    const computed = metaDuration ?? (await videoTrack.computeDuration({ skipLiveWait: true }).catch(() => 0));
    this.duration = Math.max(0, computed > this.streamOrigin ? computed - this.streamOrigin : computed);
  }

  private async configureDecoders(): Promise<void> {
    if (this.videoConfig) {
      this.videoDecoder = new VideoDecoder({
        output: (frame) => this.onVideoFrame(frame),
        error: (error) => this.fail(error instanceof Error ? error : new Error(String(error))),
      });
      await this.configureVideoDecoder(this.videoDecoder, this.videoConfig);
    }
    if (this.audioConfig) {
      this.audioDecoder = new AudioDecoder({
        output: (data) => this.onAudioData(data),
        error: (error) => this.fail(error instanceof Error ? error : new Error(String(error))),
      });
      this.audioDecoder.configure(this.audioConfig);
    }
  }

  private async configureVideoDecoder(decoder: VideoDecoder, config: VideoDecoderConfig): Promise<void> {
    const attempts: VideoDecoderConfig[] = [
      { ...config, hardwareAcceleration: config.hardwareAcceleration ?? "no-preference" },
      { ...config, hardwareAcceleration: "prefer-software" },
      { ...config, hardwareAcceleration: "prefer-hardware" },
    ];
    let lastError: unknown;
    for (const attempt of attempts) {
      try {
        if (typeof VideoDecoder.isConfigSupported === "function") {
          const support = await VideoDecoder.isConfigSupported(attempt);
          if (!support.supported) continue;
          decoder.configure(support.config ?? attempt);
          return;
        }
        decoder.configure(attempt);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Unable to configure VideoDecoder");
  }

  private async seekPackets(packetTime: number): Promise<void> {
    if (this.videoSink) {
      const key = packetTime > this.streamOrigin + 0.05
        ? await this.videoSink.getKeyPacket(packetTime)
        : await this.videoSink.getFirstKeyPacket();
      this.nextVideoPacket = key ?? (await this.videoSink.getFirstPacket());
    }
    if (this.audioSink) {
      const packet = packetTime > this.streamOrigin + 0.05
        ? await this.audioSink.getPacket(packetTime)
        : await this.audioSink.getFirstPacket();
      this.nextAudioPacket = packet ?? (await this.audioSink.getFirstPacket());
    }
  }

  private async ensureAudio(): Promise<void> {
    if (this.audioCtx) return;
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.audioCtx = new Ctor();
    this.gain = this.audioCtx.createGain();
    this.gain.gain.value = this.volume;
    this.gain.connect(this.audioCtx.destination);
    if (this.audioCtx.state === "suspended") {
      await Promise.race([this.audioCtx.resume().catch(() => undefined), sleep(300)]);
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    const generation = this.pipelineGeneration;
    try {
      while (!this.pumpAbort && !this.destroyed && generation === this.pipelineGeneration) {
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
            const duration = this.getDuration();
            if (duration > 0 && this.currentTime < duration - 1.25) {
              await sleep(120);
              await this.tryResumePackets();
              if (this.nextVideoPacket || this.nextAudioPacket) continue;
            }
            this.setStatus(this.clock.playing ? "ended" : this.status);
            break;
          }
          await sleep(40);
        }
      }
    } catch (error) {
      if (this.pumpAbort || this.destroyed) return;
      await this.handleNetworkDrop(error);
    } finally {
      this.pumping = false;
    }
  }

  private async tryResumePackets(): Promise<void> {
    try {
      if (!this.nextVideoPacket && this.videoSink) {
        this.nextVideoPacket = await this.videoSink.getKeyPacket(packetTimeForSeek(this.currentTime, this.streamOrigin), { skipLiveWait: true });
      }
      if (!this.nextAudioPacket && this.audioSink) {
        this.nextAudioPacket = await this.audioSink.getPacket(packetTimeForSeek(this.currentTime, this.streamOrigin), { skipLiveWait: true });
      }
    } catch {
      // Keep waiting for the transcoder to catch up.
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
    if (this.destroyed || this.pumpAbort) {
      frame.close();
      return;
    }
    this.videoFrames.push(frame);
    this.videoFrames.sort((a, b) => a.timestamp - b.timestamp);
    if (this.videoFrames.length > 24) {
      const extra = this.videoFrames.shift();
      extra?.close();
    }
    if (!this.presentedFrame) {
      this.presentVideo(mediaTimeFromClock(this.clock, this.audioCtx?.currentTime ?? 0), true);
    }
  }

  private onAudioData(data: AudioData): void {
    try {
      if (!this.audioCtx || this.destroyed) {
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
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.loop);
    const mediaNow = mediaTimeFromClock(this.clock, this.audioCtx?.currentTime ?? 0);
    this.presentVideo(mediaNow, false);
    this.options.onTime?.(this.currentTime, this.getDuration());
    if (this.clock.playing && this.videoFrames.length === 0 && this.nextVideoPacket) {
      if (this.status === "playing") this.setStatus("buffering");
    } else if (this.status === "buffering" && this.videoFrames.length > 0) {
      this.setStatus(this.clock.playing ? "playing" : "paused");
    }
    this.trimAudio(mediaNow);
  };

  private presentVideo(mediaNow: number, forceFirst: boolean): void {
    while (this.videoFrames.length > 0) {
      const frame = this.videoFrames[0];
      const frameTime = frame.timestamp / 1_000_000;
      if (!forceFirst && shouldDropVideoFrame(frameTime, mediaNow) && this.videoFrames.length > 1) {
        this.videoFrames.shift();
        frame.close();
        continue;
      }
      if (!forceFirst && this.presentedFrame && !shouldPresentVideoFrame(frameTime, mediaNow)) break;
      this.videoFrames.shift();
      this.drawFrame(frame);
      frame.close();
      this.presentedFrame = true;
      break;
    }
  }

  private drawFrame(frame: VideoFrame): void {
    const width = frame.displayWidth || frame.codedWidth;
    const height = frame.displayHeight || frame.codedHeight;
    if (width <= 0 || height <= 0) return;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    try {
      this.ctx2d.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
    } catch {
      try {
        this.ctx2d.drawImage(frame as unknown as CanvasImageSource, 0, 0, this.canvas.width, this.canvas.height);
      } catch {
        // Keep the last good frame rather than crashing playback.
      }
    }
  }

  private trimAudio(mediaNow: number): void {
    this.pendingAudio = this.pendingAudio.filter((chunk) => chunk.timestamp + chunk.duration >= mediaNow - 1.5);
  }

  private async waitForBuffer(): Promise<void> {
    const started = Date.now();
    while (!this.pumpAbort && !this.destroyed && Date.now() - started < 15000) {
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
    if (this.pumpAbort || this.destroyed) return;
    try {
      const resumeAt = this.currentTime;
      this.clock = seekClock(packetTimeForSeek(resumeAt, this.streamOrigin));
      await this.reopenFrom(resumeAt);
      this.reconnectAttempt = 0;
      if (this.wantPlaying) await this.play();
      else this.setStatus("paused");
      void this.pump();
    } catch {
      if (!this.pumpAbort && !this.destroyed) void this.handleNetworkDrop(error);
    }
  }

  private async reopenFrom(seconds: number): Promise<void> {
    this.clearVideoFrames();
    this.pendingAudio = [];
    this.input?.dispose();
    this.input = null;
    this.closeDecoders();
    await this.openPipeline();
    await this.seekPackets(packetTimeForSeek(seconds, this.streamOrigin));
  }

  private closeDecoders(): void {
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
  }

  private clearVideoFrames(): void {
    for (const frame of this.videoFrames) frame.close();
    this.videoFrames = [];
  }

  private async waitForPumpIdle(): Promise<void> {
    const started = Date.now();
    while (this.pumping && Date.now() - started < 2000) {
      await sleep(10);
    }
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
