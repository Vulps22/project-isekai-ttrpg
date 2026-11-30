import { useState } from 'react';
import { Swords } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';
import { CreaturePicker } from './SkillDialogs';

function StartEncounter() {
  const g = useGame();
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<bigint[]>([]);
  const candidates = g.creatures.filter(c => c.alive);
  return (
    <div className="space-y-2">
      <Input placeholder="Encounter name" value={name} onChange={e => setName(e.target.value)} />
      <div className="grid max-h-40 grid-cols-2 gap-1 overflow-y-auto">
        {candidates.map(c => (
          <label key={String(c.id)} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={picked.includes(c.id)}
              onCheckedChange={v => setPicked(p => (v ? [...p, c.id] : p.filter(x => x !== c.id)))}
            />
            {c.name} {c.level > 0 && <span className="text-muted-foreground">lv {c.level}</span>}
          </label>
        ))}
      </div>
      <Button
        size="sm"
        disabled={picked.length === 0}
        onClick={async () => {
          await g.call(conn => conn.reducers.startEncounter({ name, creatureIds: picked }));
          setPicked([]);
          setName('');
        }}
      >
        <Swords /> Start encounter
      </Button>
    </div>
  );
}

/** Turn order (Speed rolls, highest first), round counter and turn controls. */
export function EncounterTracker() {
  const g = useGame();
  const [joiner, setJoiner] = useState('0');
  const enc = g.encounters.find(e => e.active);
  if (!enc) {
    if (!g.isSm) return null;
    return (
      <div className="system-panel p-3 space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Encounter</h3>
        <StartEncounter />
      </div>
    );
  }
  const order = g.participants.filter(p => p.encounterId === enc.id).sort((a, b) => a.order - b.order);
  const current = order[enc.turnIndex % Math.max(1, order.length)];
  const currentCreature = current && g.creatureById.get(current.creatureId);

  return (
    <div className="system-panel p-3 space-y-2">
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-primary">{enc.name}</h3>
        <span className="text-xs text-muted-foreground">Round {enc.round} · 10s a round</span>
      </div>
      <ol className="space-y-1">
        {order.map(p => {
          const c = g.creatureById.get(p.creatureId);
          const isTurn = p.id === current?.id;
          return (
            <li
              key={String(p.id)}
              className={cn('flex items-center justify-between rounded px-2 py-1 text-sm', isTurn && 'bg-primary/15 ring-1 ring-primary/40')}
            >
              <span className={cn(!c?.alive && 'line-through opacity-50')}>{c?.name ?? '?'}</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {g.controls(c) && c && `AP ${c.ap} · `}speed {p.speedRoll}
              </span>
            </li>
          );
        })}
      </ol>
      {g.controls(currentCreature) && (
        <Button size="sm" className="w-full" onClick={() => g.call(conn => conn.reducers.nextTurn({ encounterId: enc.id }))}>
          End {currentCreature?.name}'s turn
        </Button>
      )}
      {g.isSm && (
        <div className="space-y-2 border-t pt-2">
          <div className="flex gap-2">
            <div className="flex-1">
              <CreaturePicker value={joiner} onChange={setJoiner} allowNone={false} />
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={joiner === '0'}
              onClick={() => g.call(conn => conn.reducers.joinEncounter({ encounterId: enc.id, creatureId: BigInt(joiner) }))}
            >
              Add
            </Button>
          </div>
          <Button size="sm" variant="destructive" className="w-full" onClick={() => g.call(conn => conn.reducers.endEncounter({ encounterId: enc.id }))}>
            End combat and process the queue
          </Button>
        </div>
      )}
    </div>
  );
}
