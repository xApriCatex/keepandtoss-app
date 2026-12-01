// Estimated file sizes. iOS has no public file-size call before iOS 27, and the undocumented one is a review risk
// (Apple DTS), so sizes come from pixels and length, by format, and the screen always says "about".

/** HEIC photo, bytes per pixel (a 12 MP iPhone photo is about 2.5 MB). */
const PHOTO_BPP = 0.2;
/** PNG screenshot, bytes per pixel (about 1.5 MB on a modern iPhone). */
const SCREENSHOT_BPP = 0.5;
/** The short video inside a Live Photo. */
const LIVE_EXTRA = 2.5 * 1024 * 1024;
/** HEVC video, bytes per pixel per second at 30 fps (1080p about 0.8 MB/s, 4K about 3.3 MB/s). */
const VIDEO_BPPS = 0.4;
/** Screen recordings are mostly still and compress well. */
const RECORDING_BPPS = 0.15;
/** Slow motion records 120-240 frames a second. */
const SLOMO = 3;
const MIN = 50 * 1024;

export type Sizeable = {
  w: number;
  h: number;
  video: boolean;
  duration: number;
  screenshot: boolean;
  screenRec: boolean;
  live: boolean;
  slomo: boolean;
};

export function estimate(s: Sizeable): number {
  const px = Math.max(0, s.w) * Math.max(0, s.h) || 12_000_000;
  if (s.video) {
    const rate = px * (s.screenRec ? RECORDING_BPPS : VIDEO_BPPS) * (s.slomo ? SLOMO : 1);
    return Math.max(MIN, Math.round(rate * Math.max(0, s.duration)));
  }
  const still = px * (s.screenshot ? SCREENSHOT_BPP : PHOTO_BPP);
  return Math.max(MIN, Math.round(still + (s.live ? LIVE_EXTRA : 0)));
}

/** "about 1.4 GB", "about 820 MB", "about 3 MB". Never more precise than the estimate is. */
export function aboutBytes(n: number): string {
  const MB = 1024 * 1024;
  const GB = 1024 * MB;
  if (n >= GB) return `about ${(n / GB).toFixed(n >= 10 * GB ? 0 : 1)} GB`;
  if (n >= 10 * MB) return `about ${Math.round(n / MB / 10) * 10} MB`;
  return `about ${Math.max(1, Math.round(n / MB))} MB`;
}
