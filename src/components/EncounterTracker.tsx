import { useState } from 'react';
import { Swords, X } from 'lucide-react';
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

/** Whose turn it is in the active encounter, if there is one. */
function useTurn() {
  const g = useGame();
  const enc = g.encounters.find(e => e.active);
  const order = enc ? g.participants.filter(p => p.encounterId === enc.id).sort((a, b) => a.order - b.order) : [];
  const current = enc ? order[enc.turnIndex % Math.max(1, order.length)] : undefined;
  const currentCreature = current && g.creatureById.get(current.creatureId);
  return { enc, order, current, currentCreature };
}

/** The map-corner button: "Encounter", or whose turn it is. Hidden from players when there's no fight. */
export function EncounterButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  const g = useGame();
  const { enc, currentCreature: c } = useTurn();
  if (!enc && !g.isSm) return null;
  return (
    <Button size="sm" variant={open ? 'default' : 'secondary'} className="max-w-64 shadow-lg" onClick={onClick}>
      {!enc ? (
        <>
          <Swords /> Encounter
        </>
      ) : (
        <>
          <span className="grid size-5 shrink-0 place-items-center overflow-hidden rounded-full border bg-secondary text-[9px] font-bold">
            {c?.tokenUrl ? <img src={c.tokenUrl} alt="" className="size-full object-cover" /> : c?.name ? c.name.slice(0, 2) : '?'}
          </span>
          <span className="truncate">{c?.name || '????'}'s turn</span>
        </>
      )}
    </Button>
  );
}

/** Turn order (Speed rolls, highest first), round counter and turn controls. */
export function EncounterTracker({ onClose }: { onClose: () => void }) {
  const g = useGame();
  const [joiner, setJoiner] = useState('0');
  const { enc, order, current, currentCreature } = useTurn();
  const close = (
    <Button size="icon-sm" variant="ghost" title="Close" onClick={onClose}>
      <X />
    </Button>
  );
  if (!enc) {
    if (!g.isSm) return null;
    return (
      <div className="system-panel w-80 max-w-full space-y-2 self-end bg-background/95 p-3 backdrop-blur">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Encounter</h3>
          {close}
        </div>
        <StartEncounter />
      </div>
    );
  }

  return (
    <div className="system-panel w-80 max-w-full space-y-2 self-end overflow-y-auto bg-background/95 p-3 backdrop-blur">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-primary">{enc.name}</h3>
        <span className="ml-auto text-xs text-muted-foreground">Round {enc.round} · 10s a round</span>
        {close}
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
              <span className={cn(c && !c.alive && 'line-through opacity-50')}>{c?.name || '????'}</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {g.controls(c) && c && `AP ${c.ap} · `}speed {p.speedRoll}
              </span>
            </li>
          );
        })}
      </ol>
      {g.controls(currentCreature) && (
        <Button size="sm" className="w-full" onClick={() => g.call(conn => conn.reducers.nextTurn({ encounterId: enc.id }))}>
          End {currentCreature?.name || '????'}'s turn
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
