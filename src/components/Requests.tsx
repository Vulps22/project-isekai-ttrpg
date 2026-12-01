import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { sameId, useGame } from '@/game/GameContext';
import type { Request } from '@/module_bindings/types';

const SECTIONS = [
  { key: 'basics', label: 'Name, level, age and titles' },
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
    <div className="space-y-3">
      <p>{req.text}</p>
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
      {req.kind === 'fate' && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={e => {
            e.preventDefault();
            void answer('roll', [], Math.max(1, Number(level) || 1));
          }}
        >
          <div>
            <Label className="text-xs">Challenge level</Label>
            <Input autoFocus className="h-8 w-24" type="number" min={1} value={level} onChange={e => setLevel(e.target.value)} />
          </div>
          <Button size="sm" type="submit">Roll Fate</Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => answer('decline')}>
            No roll needed
          </Button>
        </form>
      )}
      {req.kind === 'attack' && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => answer('defend')}>Defend (Reaction)</Button>
          <Button size="sm" variant="outline" onClick={() => answer('take')}>Take it</Button>
        </div>
      )}
      {req.kind === 'luck' && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => answer('luck')}>Use Luck</Button>
          <Button size="sm" variant="outline" onClick={() => answer('take')}>Take it</Button>
        </div>
      )}
    </div>
  );
}

const TITLES: Record<string, string> = {
  attack: 'Incoming attack',
  luck: 'Failed Fate',
  appraisal: 'Appraisal request',
  action: 'Action to judge',
  fate: 'Set the challenge',
};

/**
 * Prompts waiting on me (appraisal permission, SM action calls, incoming
 * attacks) take over the screen one at a time. There's no clicking out:
 * the game waits on the answer.
 */
export function Requests() {
  const g = useGame();
  const mine = g.requests
    .filter(
      r =>
        r.status === 'pending' &&
        (sameId(r.responder, g.identity) || (g.isSm && g.players.some(p => p.isSm && sameId(p.identity, r.responder))))
    )
    .sort((a, b) => Number(a.id - b.id));
  const req = mine[0];
  if (!req) return null;
  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        onInteractOutside={e => e.preventDefault()}
        onEscapeKeyDown={e => e.preventDefault()}
        className="border-primary/50"
      >
        <DialogHeader>
          <DialogTitle className="text-primary">{TITLES[req.kind] ?? 'The System asks'}</DialogTitle>
          <DialogDescription>
            {mine.length > 1 ? `${mine.length - 1} more waiting after this.` : 'Answer to carry on.'}
          </DialogDescription>
        </DialogHeader>
        <RequestCard key={String(req.id)} req={req} />
      </DialogContent>
    </Dialog>
  );
}
