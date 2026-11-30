import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { sameId, useGame } from '@/game/GameContext';
import type { Request } from '@/module_bindings/types';

const SECTIONS = [
  { key: 'basics', label: 'Name, age and titles' },
  { key: 'stats', label: 'Stats' },
];

function RequestCard({ req }: { req: Request }) {
  const g = useGame();
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState<string[]>(['basics']);
  const [level, setLevel] = useState(() => String(g.creatureById.get(req.targetId)?.level ?? 10));
  const answer = (response: string, sections: string[] = [], targetLevel = 0) =>
    g.call(conn => conn.reducers.respondRequest({ requestId: req.id, response, sections, targetLevel }));

  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 space-y-2">
      <p className="text-sm">{req.text}</p>
      {req.kind === 'appraisal' && !choosing && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => answer('yes')}>Yes</Button>
          <Button size="sm" variant="outline" onClick={() => answer('no')}>No</Button>
          <Button size="sm" variant="ghost" onClick={() => setChoosing(true)}>Choose</Button>
        </div>
      )}
      {req.kind === 'appraisal' && choosing && (
        <div className="space-y-2">
          {SECTIONS.map(s => (
            <label key={s.key} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={picked.includes(s.key)}
                onCheckedChange={v => setPicked(p => (v ? [...p, s.key] : p.filter(x => x !== s.key)))}
              />
              {s.label}
            </label>
          ))}
          <Button size="sm" onClick={() => answer('choose', picked)}>Share these</Button>
        </div>
      )}
      {req.kind === 'action' && (
        <div className="flex flex-wrap items-end gap-2">
          <Button size="sm" onClick={() => answer('accept')}>Accept</Button>
          <Button size="sm" variant="outline" onClick={() => answer('decline')}>Decline</Button>
          <div className="flex items-end gap-1">
            <div>
              <Label className="text-xs">vs level</Label>
              <Input className="h-7 w-20" type="number" min={1} value={level} onChange={e => setLevel(e.target.value)} />
            </div>
            <Button size="sm" variant="secondary" onClick={() => answer('fate', [], Math.max(1, Number(level) || 1))}>
              Roll Fate
            </Button>
          </div>
        </div>
      )}
      {req.kind === 'attack' && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => answer('defend')}>Defend (Reaction)</Button>
          <Button size="sm" variant="outline" onClick={() => answer('take')}>Take it</Button>
        </div>
      )}
    </div>
  );
}

/** Pop-ups waiting on me: appraisal permission, SM action calls, incoming attacks. */
export function Requests() {
  const g = useGame();
  const mine = g.requests.filter(
    r => r.status === 'pending' && (sameId(r.responder, g.identity) || (g.isSm && g.players.some(p => p.isSm && sameId(p.identity, r.responder))))
  );
  if (mine.length === 0) return null;
  return (
    <div className="system-panel p-3 space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-widest text-primary">Waiting on you</h3>
      {[...mine]
        .sort((a, b) => Number(a.id - b.id))
        .map(r => (
          <RequestCard key={String(r.id)} req={r} />
        ))}
    </div>
  );
}
