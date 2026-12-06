// Pure mixer maths: slider values to gains, mute/solo rules, speed limits.

export const MIN_DB = -40; // slider bottom; treated as silence
export const MAX_DB = 6;
export const MIN_SPEED = 0.5;
export const MAX_SPEED = 1.5;
/** One press of Slower or Faster (the player bar, the - and + keys). */
export const SPEED_STEP = 0.05;

export interface ChannelState {
  name: string;
  volumeDb: number;
  muted: boolean;
  solo: boolean;
}

/** dB to linear amplitude. The bottom of the slider means fully silent. */
export function dbToGain(db: number): number {
  if (!Number.isFinite(db) || db <= MIN_DB) return 0;
  return Math.pow(10, db / 20);
}

export function clampDb(db: number): number {
  if (Number.isNaN(db)) return 0;
  return Math.min(MAX_DB, Math.max(MIN_DB, db));
}

/** Clamp to [0.5, 1.5] and round to 0.01 so the label and the audio agree. */
export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  const clamped = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
  return Math.round(clamped * 100) / 100;
}

/**
 * Whether a channel is heard. Mute always wins; when any channel is soloed,
 * only soloed channels are heard (the usual mixing-desk rule).
 */
export function isAudible(channel: ChannelState, anySolo: boolean): boolean {
  if (channel.muted) return false;
  return anySolo ? channel.solo : true;
}

/** Final linear gain per channel name. */
export function effectiveGains(channels: readonly ChannelState[]): Record<string, number> {
  const anySolo = channels.some((c) => c.solo);
  const gains: Record<string, number> = {};
  for (const c of channels) {
    gains[c.name] = isAudible(c, anySolo) ? dbToGain(c.volumeDb) : 0;
  }
  return gains;
}

export function formatDb(db: number): string {
  if (db <= MIN_DB) return "-inf dB";
  const rounded = Math.round(db * 10) / 10;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} dB`;
}
