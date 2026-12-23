import { detectMcu, readWebGlRenderer, type McuKind } from "./mcu";
import { probeServer } from "../jellyfin/client";
import { validateServerUrl } from "../url";

export interface CheckResult {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

async function codecSupported(
  kind: "video" | "audio",
  config: VideoDecoderConfig | AudioDecoderConfig,
): Promise<boolean> {
  try {
    if (kind === "video") {
      if (typeof VideoDecoder === "undefined") return false;
      const result = await VideoDecoder.isConfigSupported(config as VideoDecoderConfig);
      return Boolean(result.supported);
    }
    if (typeof AudioDecoder === "undefined") return false;
    const result = await AudioDecoder.isConfigSupported(config as AudioDecoderConfig);
    return Boolean(result.supported);
  } catch {
    return false;
  }
}

export async function runCapabilityChecks(serverUrl?: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const videoDecoder = typeof VideoDecoder !== "undefined";
  const audioDecoder = typeof AudioDecoder !== "undefined";
  results.push({
    id: "webcodecs",
    label: "WebCodecs",
    ok: videoDecoder && audioDecoder,
    detail: `VideoDecoder ${videoDecoder ? "available" : "missing"}, AudioDecoder ${audioDecoder ? "available" : "missing"}`,
  });

  const h264 = await codecSupported("video", {
    codec: "avc1.42E01E",
    codedWidth: 1280,
    codedHeight: 720,
  });
  const aac = await codecSupported("audio", {
    codec: "mp4a.40.2",
    sampleRate: 48000,
    numberOfChannels: 2,
  });
  results.push({
    id: "codecs",
    label: "H.264 + AAC decode",
    ok: h264 && aac,
    detail: `H.264 ${h264 ? "supported" : "unsupported"}, AAC ${aac ? "supported" : "unsupported"}`,
  });

  const audioContextOk = typeof AudioContext !== "undefined" || typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext !== "undefined";
  results.push({
    id: "webaudio",
    label: "Web Audio",
    ok: audioContextOk,
    detail: audioContextOk ? "AudioContext is available. Use the test chime after a tap." : "AudioContext is missing.",
  });

  const gpu = readWebGlRenderer();
  const mcu: McuKind = detectMcu(`${gpu.vendor} ${gpu.renderer}`);
  results.push({
    id: "webgl",
    label: "WebGL GPU / MCU",
    ok: gpu.renderer !== "WebGL unavailable",
    detail: `${gpu.renderer || "unknown"} · ${mcu === "unknown" ? "MCU unknown" : mcu}`,
  });

  results.push({
    id: "viewport",
    label: "Viewport",
    ok: window.innerWidth > 0 && window.innerHeight > 0,
    detail: `${window.innerWidth}×${window.innerHeight} CSS px · DPR ${window.devicePixelRatio || 1}`,
  });

  if (serverUrl) {
    const validated = validateServerUrl(serverUrl);
    if (!validated.ok) {
      results.push({
        id: "server",
        label: "Jellyfin HTTPS / CORS",
        ok: false,
        detail: validated.error,
      });
    } else {
      const probe = await probeServer(validated.url);
      results.push({
        id: "server",
        label: "Jellyfin HTTPS / CORS",
        ok: probe.reachable && probe.cors && probe.https && !probe.error,
        detail: probe.info
          ? `${probe.info.ServerName ?? "Jellyfin"} ${probe.info.Version ?? ""} reachable over HTTPS`
          : probe.error ?? "Could not reach /System/Info/Public",
      });
    }
  }

  return results;
}

export async function playTestChime(): Promise<void> {
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctor();
  if (ctx.state === "suspended") await ctx.resume();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = 880;
  gain.gain.value = 0.0001;
  osc.connect(gain);
  gain.connect(ctx.destination);
  const now = ctx.currentTime;
  gain.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
  osc.start(now);
  osc.stop(now + 0.4);
  await new Promise((resolve) => setTimeout(resolve, 450));
  await ctx.close();
}
