import { useState } from 'react';
import { Send, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useGame } from '@/game/GameContext';
import { fmt } from '@/lib/utils';
import { EVENT_KINDS } from './SmSheetActions';
import { StatusWindow } from './StatusWindow';

/** "Level 5 goblin": ask for a creature by level and species and get a stat line. */
function Generator() {
  const g = useGame();
  const [species, setSpecies] = useState('Goblin');
  const [level, setLevel] = useState('5');
  const [name, setName] = useState('');
  const [extra, setExtra] = useState<bigint[]>([]);
  const optional = g.skills.filter(s => !s.starter);
  return (
    <div className="system-panel p-4 space-y-3">
      <h3 className="text-sm font-semibold text-primary">Generate a creature</h3>
      <div className="grid grid-cols-3 gap-2">
        <div className="space-y-1">
          <Label>Level</Label>
          <Input type="number" min={1} value={level} onChange={e => setLevel(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Species</Label>
          <Input value={species} onChange={e => setSpecies(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Name (optional)</Label>
          <Input value={name} onChange={e => setName(e.target.value)} placeholder="Grub" />
        </div>
      </div>
      <div>
        <Label className="mb-1 block">Extra skills</Label>
        <div className="grid max-h-32 grid-cols-3 gap-1 overflow-y-auto text-sm">
          {optional.map(s => (
            <label key={String(s.id)} className="flex items-center gap-2">
              <Checkbox
                checked={extra.includes(s.id)}
                onCheckedChange={v => setExtra(p => (v ? [...p, s.id] : p.filter(x => x !== s.id)))}
              />
              {s.name}
            </label>
          ))}
        </div>
      </div>
      <Button
        onClick={() =>
          g.call(conn =>
            conn.reducers.generateCreature({ name, species, level: Math.max(1, Number(level) || 1), skillIds: extra })
          )
        }
      >
        Generate level {level || 1} {species || 'creature'}
      </Button>
    </div>
  );
}

/** The queue: events wait here until combat ends or the SM pushes. */
function Queue() {
  const g = useGame();
  const items = [...g.queue].sort((a, b) => Number(a.seq - b.seq));
  return (
    <div className="system-panel p-4 space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-primary">Queue ({items.length})</h3>
        <Button size="sm" disabled={items.length === 0} onClick={() => g.call(conn => conn.reducers.pushQueue({}))}>
          <Send /> Push
        </Button>
      </div>
      {items.length === 0 && <p className="text-sm text-muted-foreground">Nothing queued. Players keep playing while you queue changes here.</p>}
      <ul className="space-y-1 text-sm">
        {items.map(e => {
          const who = g.creatureById.get(e.creatureId)?.name ?? '?';
          const def = EVENT_KINDS[e.kind]?.def === 'stat' ? g.statById.get(e.defId)?.name : g.skillById.get(e.defId)?.name;
          const label =
            e.kind === 'kill'
              ? e.text
              : `${EVENT_KINDS[e.kind]?.label ?? e.kind}: ${who}${def ? ` · ${def}` : ''}${e.amount ? ` · ${fmt(e.amount, 3)}` : ''}${e.text ? ` · ${e.text}` : ''}`;
          return (
            <li key={String(e.id)} className="flex items-center justify-between gap-2 rounded bg-muted/50 px-2 py-1">
              <span>{label}</span>
              <button className="text-muted-foreground hover:text-destructive" onClick={() => g.call(conn => conn.reducers.cancelEvent({ id: e.id }))}>
                <X className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Every creature at the table, with owner assignment. Pick one to open its window. */
function Roster({ selected, onSelect }: { selected?: bigint; onSelect: (id: bigint) => void }) {
  const g = useGame();
  return (
    <div className="system-panel p-4 space-y-2">
      <h3 className="text-sm font-semibold text-primary">Creatures</h3>
      <ul className="space-y-1">
        {[...g.creatures]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(c => (
            <li key={String(c.id)} className={`flex items-center gap-2 rounded px-2 py-1 text-sm ${selected === c.id ? 'bg-primary/15' : ''}`}>
              <button className="flex-1 text-left" onClick={() => onSelect(c.id)}>
                <span className={c.alive ? '' : 'line-through opacity-60'}>{c.name}</span>{' '}
                <span className="text-muted-foreground">lv {c.level} {c.species}</span>
              </button>
              <Select
                value={c.owner ? c.owner.toHexString() : 'sm'}
                onValueChange={v => {
                  const p = g.players.find(p => p.identity.toHexString() === v);
                  void g.call(conn => conn.reducers.assignCreature({ creatureId: c.id, owner: p?.identity }));
                }}
              >
                <SelectTrigger size="sm" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sm">SM controlled</SelectItem>
                  {g.players.map(p => (
                    <SelectItem key={p.identity.toHexString()} value={p.identity.toHexString()}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <button
                title="Delete"
                className="text-muted-foreground hover:text-destructive"
                onClick={() => confirm(`Delete ${c.name}?`) && g.call(conn => conn.reducers.deleteCreature({ creatureId: c.id }))}
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
      </ul>
    </div>
  );
}

export function SmPanel() {
  const [selected, setSelected] = useState<bigint>();
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_420px]">
      <div className="space-y-4">
        <Generator />
        <Queue />
      </div>
      <Roster selected={selected} onSelect={setSelected} />
      <div>{selected !== undefined && <StatusWindow creatureId={selected} />}</div>
    </div>
  );
}
