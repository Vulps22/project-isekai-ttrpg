/**
 * The notification chime. Every notification gets the same pitch; bursts are
 * spaced out a little so dozens in a few seconds still read as separate pings.
 */
let ctx: AudioContext | null = null;
let nextAt = 0;
const SPACING = 0.12;

export function chime() {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;
    const start = Math.max(now, nextAt);
    nextAt = start + SPACING;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 1046.5; // C6
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.18, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.4);
  } catch {
    // No audio available (or not allowed yet): stay quiet.
  }
}
