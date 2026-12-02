import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { sameId, useGame } from '@/game/GameContext';
import type { Request } from '@/module_bindings/types';
import { specFor } from '@/game/skills';
import { allSteps } from '../../spacetimedb/src/skills/spec';

const SECTION_LABEL: Record<string, string> = {
  basics: 'Name, species, age and class',
  level: 'Level',
  titles: 'Titles',
  pools: 'Health, mana and stamina',
  stats: 'Stats',
  actions: 'Actions',
  skills: 'Skills',
  items: 'Items',
  xp: 'XP',
};

/** The sheet sections this appraisal asks to see. */
function askedSections(def: Parameters<typeof specFor>[0]): string[] {
  const step = allSteps(specFor(def)).find(s => s.kind === 'reveal' && s.askTarget);
  return step && step.kind === 'reveal' ? step.show : ['basics'];
}

function RequestCard({ req }: { req: Request }) {
  const g = useGame();
  const [choosing, setChoosing] = useState(false);
  const asked = req.kind === 'appraisal' ? askedSections(g.skillById.get(req.skillId)) : [];
  const [picked, setPicked] = useState<string[]>(asked);
  // Defence skills the defender may add to Reaction.
  const defences =
    req.kind === 'attack'
      ? g.creatureSkills.filter(r => r.creatureId === req.targetId && specFor(g.skillById.get(r.skillId)).defence)
      : [];
  const [committed, setCommitted] = useState<string[]>([]);
  const [level, setLevel] = useState('10');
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
          {asked.map(k => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={picked.includes(k)}
                onCheckedChange={v => setPicked(p => (v ? [...p, k] : p.filter(x => x !== k)))}
              />
              {SECTION_LABEL[k] ?? k}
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
      {req.kind === 'link' && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => answer('yes')}>Accept</Button>
          <Button size="sm" variant="outline" onClick={() => answer('no')}>Refuse</Button>
        </div>
      )}
      {(req.kind === 'fate' || req.kind === 'challenge') && (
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
        <div className="space-y-2">
          {defences.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">Add to Reaction:</p>
              {defences.map(r => {
                const id = String(r.skillId);
                return (
                  <label key={id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={committed.includes(id)}
                      onCheckedChange={v => setCommitted(p => (v ? [...p, id] : p.filter(x => x !== id)))}
                    />
                    {g.skillById.get(r.skillId)?.name} {r.level}
                  </label>
                );
              })}
            </div>
          )}
          <div className="flex gap-2">
            <Button size="sm" onClick={() => answer('defend', committed)}>Defend</Button>
            <Button size="sm" variant="outline" onClick={() => answer('take')}>Take it</Button>
          </div>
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
  challenge: 'Set the challenge',
  link: 'Mind link',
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
  // One area attack hitting several of the SM's creatures comes as one card.
  const group =
    req.kind === 'attack'
      ? mine.filter(r => r.kind === 'attack' && r.actorId === req.actorId && r.skillId === req.skillId && r.note === req.note)
      : [req];
  const after = mine.length - group.length;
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
            {after > 0 ? `${after} more waiting after this.` : 'Answer to carry on.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 divide-y divide-border/50 [&>*:not(:first-child)]:pt-4">
          {group.map(r => (
            <RequestCard key={String(r.id)} req={r} />
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
