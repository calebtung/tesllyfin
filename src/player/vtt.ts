export interface VttCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestamp(value: string): number {
  const cleaned = value.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 3) {
    const [h, m, s] = parts;
    return Number(h) * 3600 + Number(m) * 60 + Number(s);
  }
  if (parts.length === 2) {
    const [m, s] = parts;
    return Number(m) * 60 + Number(s);
  }
  return Number(cleaned);
}

function stripTags(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

export function parseVtt(input: string): VttCue[] {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = text.split(/\n{2,}/);
  const cues: VttCue[] = [];

  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trimEnd());
    const useful = lines.filter((line) => line && !line.startsWith("WEBVTT") && !line.startsWith("NOTE") && !line.startsWith("STYLE") && !line.startsWith("REGION"));
    if (useful.length === 0) continue;
    const timingIndex = useful.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const timing = useful[timingIndex];
    const [startRaw, endRaw] = timing.split("-->");
    if (!startRaw || !endRaw) continue;
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw.trim().split(/\s+/)[0] ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const cueText = stripTags(useful.slice(timingIndex + 1).join("\n"));
    if (!cueText) continue;
    cues.push({ start, end, text: cueText });
  }

  return cues.sort((a, b) => a.start - b.start);
}

export function cueAtTime(cues: VttCue[], time: number): VttCue | null {
  for (const cue of cues) {
    if (time >= cue.start && time < cue.end) return cue;
  }
  return null;
}
