import { useEffect, useMemo, useRef, useState } from 'react';
import { Skull } from 'lucide-react';
import { useGame } from '@/game/GameContext';
import type { RollLog } from '@/module_bindings/types';
import { cn } from '@/lib/utils';

// The clip's timeline, in ms.
const FADE_IN = 1000;
const SETTLE_AT = FADE_IN + 2000; // spins for ~2s after the fade-in
const VERDICT_AT = SETTLE_AT + 1000; // then a 1s pause before PASS/FAIL
const FADE_OUT_AT = VERDICT_AT + 1800;
const DONE_AT = FADE_OUT_AT + 400;

/** Graphite scribbles behind the word FATE, like it was shaded in with a pencil. */
function PencilScribble() {
  const paths = useMemo(() => {
    const out: string[] = [];
    // Two passes of slanted back-and-forth hatching, like shading with a pencil.
    for (let pass = 0; pass < 2; pass++) {
      let x = 4 + pass * 4 + Math.random() * 4;
      let d = `M${x},${96 - Math.random() * 10}`;
      while (x < 330) {
        const up = 10 + Math.random() * 12;
        d += ` L${x + 14},${up}`;
        x += 5 + Math.random() * 5;
        d += ` L${x},${92 + Math.random() * 12}`;
      }
      out.push(d);
    }
    return out;
  }, []);
  return (
    <svg viewBox="0 0 340 110" className="absolute inset-0 -z-10 size-full" aria-hidden>
      <defs>
        <filter id="pencil" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="3" />
        </filter>
      </defs>
      <g filter="url(#pencil)" fill="none" strokeLinecap="round" strokeLinejoin="round">
        {paths.map((d, i) => (
          <path key={i} d={d} stroke="oklch(0.45 0.01 250 / 0.7)" strokeWidth={1.8 - i * 0.5} />
        ))}
      </g>
    </svg>
  );
}

function Clip({ roll, onDone }: { roll: RollLog; onDone: () => void }) {
  const [t, setT] = useState(0);
  const [shown, setShown] = useState(1);
  const start = useRef(performance.now());
  const finished = useRef(false);
  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    onDone();
  };

  useEffect(() => {
    const tick = setInterval(() => {
      const now = performance.now() - start.current;
      setT(now);
      if (now < SETTLE_AT) setShown(1 + Math.floor(Math.random() * Math.max(1, roll.ceiling)));
      else setShown(roll.roll);
      if (now >= DONE_AT) finish();
    }, 55);
    return () => clearInterval(tick);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roll.roll, roll.ceiling]);

  const opacity = t < FADE_IN ? t / FADE_IN : t > FADE_OUT_AT ? Math.max(0, 1 - (t - FADE_OUT_AT) / (DONE_AT - FADE_OUT_AT)) : 1;
  const settled = t >= SETTLE_AT;
  const verdict = t >= VERDICT_AT;

  return (
    <div
      className="fixed inset-0 z-[60] grid cursor-pointer place-items-center bg-black/80 backdrop-blur-sm"
      style={{ opacity }}
      onClick={finish}
      title="Click to skip"
    >
      <div className="flex flex-col items-center gap-2 text-center">
        <p className="max-w-md px-4 text-sm text-muted-foreground">{roll.description || roll.text}</p>
        <div className="relative isolate px-10 py-3">
          <PencilScribble />
          <span
            className="font-serif text-7xl font-black tracking-[0.2em] text-red-600"
            style={{ textShadow: '2px 3px 0 oklch(0.2 0.02 250), 0 0 18px oklch(0.55 0.22 25 / 0.5)' }}
          >
            FATE
          </span>
        </div>
        <Skull className="size-14 text-zinc-200 drop-shadow-[0_2px_6px_rgba(0,0,0,0.8)]" strokeWidth={1.5} />
        <span
          className={cn('font-serif text-8xl font-black tabular-nums transition-transform', settled ? 'scale-110 text-white' : 'text-zinc-300')}
          style={{ textShadow: '0 4px 14px rgba(0,0,0,0.8)' }}
        >
          {shown}
        </span>
        <span
          className={cn(
            'h-12 text-4xl font-black tracking-[0.3em] transition-opacity duration-300',
            verdict ? 'opacity-100' : 'opacity-0',
            roll.success ? 'text-emerald-400' : 'text-red-500'
          )}
          style={{ textShadow: '0 2px 10px rgba(0,0,0,0.8)' }}
        >
          {roll.success ? 'PASS' : 'FAIL'}
        </span>
      </div>
    </div>
  );
}

/**
 * Every Fate rolled at the table plays a short clip for everyone, one at a
 * time. Speed rolls for turn order don't. Rolls already there on load don't.
 */
export function FateClips() {
  const g = useGame();
  const seen = useRef<bigint | null>(null);
  const [queue, setQueue] = useState<RollLog[]>([]);

  useEffect(() => {
    if (!g.rollsReady) return;
    const max = g.rolls.reduce<bigint>((m, r) => (r.id > m ? r.id : m), 0n);
    if (seen.current === null) {
      seen.current = max;
      return;
    }
    const fresh = g.rolls.filter(r => r.id > seen.current! && r.kind !== 'speed' && (r.kind !== 'insight' || g.controls(g.creatureById.get(r.creatureId)))).sort((a, b) => Number(a.id - b.id));
    if (max > seen.current) seen.current = max;
    if (fresh.length) setQueue(q => [...q, ...fresh]);
  }, [g.rolls, g.rollsReady]);

  const current = queue[0];
  // Luck can change a roll after the fact, so show the row as it stands now.
  const live = current && (g.rolls.find(r => r.id === current.id) ?? current);
  const next = useMemo(() => () => setQueue(q => q.slice(1)), []);
  if (!live) return null;
  return <Clip key={String(live.id)} roll={live} onDone={next} />;
}
