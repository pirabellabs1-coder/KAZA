import "server-only";

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Lecture technique de la vidéo d'une annonce avec ffprobe / ffmpeg
 * (installés dans l'image Docker) : durée, résolution, date et position
 * d'enregistrement quand le téléphone les a inscrites, et quelques images
 * extraites à intervalles réguliers pour les comparer aux photos.
 */

export interface VideoFacts {
  durationS: number | null;
  width: number | null;
  height: number | null;
  createdAt: string | null;
  device: string | null;
  gps: { lat: number; lng: number } | null;
  frames: Buffer[];
}

const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

function run(cmd: string, args: string[], timeoutMs = 120_000): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout });
    });
  });
}

/** « +06.3650+002.4100/ » (ISO 6709, iPhone/Android) → coordonnées. */
function parseIso6709(value: string | undefined): { lat: number; lng: number } | null {
  if (!value) return null;
  const m = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(value.trim());
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

export async function analyzeVideo(url: string, frameCount = 4): Promise<VideoFacts | null> {
  if (!/^https:\/\//.test(url)) return null;
  const dir = await mkdtemp(join(tmpdir(), "kaza-video-"));
  const file = join(dir, "video");
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok || !res.body) return null;
    if (Number(res.headers.get("content-length") ?? 0) > MAX_VIDEO_BYTES) return null;
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(file));

    const probe = await run("ffprobe", ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", file]);
    if (probe.code !== 0) return null;
    const info = JSON.parse(probe.stdout) as {
      format?: { duration?: string; tags?: Record<string, string> };
      streams?: { codec_type?: string; width?: number; height?: number; tags?: Record<string, string> }[];
    };
    const v = info.streams?.find((s) => s.codec_type === "video");
    const tags = { ...(v?.tags ?? {}), ...(info.format?.tags ?? {}) };
    const durationS = info.format?.duration ? Number(info.format.duration) : null;

    const frames: Buffer[] = [];
    if (durationS && durationS > 0) {
      for (let i = 0; i < frameCount; i++) {
        const at = (durationS * (i + 0.5)) / frameCount;
        const out = join(dir, `f${i}.jpg`);
        const r = await run("ffmpeg", [
          "-v", "quiet", "-ss", at.toFixed(2), "-i", file,
          "-frames:v", "1", "-vf", "scale=1024:-2", "-q:v", "4", "-y", out,
        ]);
        if (r.code === 0) frames.push(await readFile(out).catch(() => Buffer.alloc(0)));
      }
    }

    return {
      durationS,
      width: v?.width ?? null,
      height: v?.height ?? null,
      createdAt: tags.creation_time ?? null,
      device: [tags["com.apple.quicktime.make"], tags["com.apple.quicktime.model"]].filter(Boolean).join(" ") || null,
      gps: parseIso6709(tags["com.apple.quicktime.location.ISO6709"] ?? tags.location),
      frames: frames.filter((f) => f.length > 0),
    };
  } catch (err) {
    console.error("[verification] vidéo:", (err as Error).message);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
