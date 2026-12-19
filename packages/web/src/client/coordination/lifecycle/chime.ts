/**
 * Ultra-soft optional chime cues (off by default). WebAudio only, guarded so
 * blocked autoplay or SSR never bothers the rest of the lifecycle UI.
 */

export type CrewChimeKind = 'needs-you' | 'settled';

let sharedContext: AudioContext | null = null;
let lastChimeAt = 0;

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedContext !== null) return sharedContext;
  const Ctor = window.AudioContext;
  if (Ctor === undefined) return null;
  try {
    sharedContext = new Ctor();
  } catch {
    sharedContext = null;
  }
  return sharedContext;
}

export function playCrewChime(kind: CrewChimeKind): void {
  const nowMs = Date.now();
  // Multiple panes/headers can observe the same transition; play one shared cue.
  if (nowMs - lastChimeAt < 400) return;
  const context = getContext();
  if (context === null) return;
  lastChimeAt = nowMs;
  try {
    if (context.state === 'suspended') {
      void context.resume().catch(() => {});
    }
    const now = context.currentTime;
    const notes = kind === 'needs-you' ? [587.33, 783.99] : [523.25, 659.25, 783.99];
    notes.forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      const start = now + index * 0.11;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.035, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.34);
    });
  } catch {
    // Audio cues are a nice-to-have; failures stay silent.
  }
}
