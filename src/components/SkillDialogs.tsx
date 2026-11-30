import { costsFor, skillInfo } from '@/game/skills';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCreatureSheet, useGame } from '@/game/GameContext';

/** Pick a creature: everyone on the map or in your encounter, plus anyone you control. */
export function CreaturePicker({
  value,
  onChange,
  exclude,
  allowNone = true,
}: {
  value: string;
  onChange: (v: string) => void;
  exclude?: bigint;
  allowNone?: boolean;
}) {
  const g = useGame();
  const options = g.creatures.filter(c => c.id !== exclude && (c.onMap || g.controls(c) || g.isSm));
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-full">
        <SelectValue placeholder="No target" />
      </SelectTrigger>
      <SelectContent>
        {allowNone && <SelectItem value="0">No target</SelectItem>}
        {options.map(c => (
          <SelectItem key={String(c.id)} value={String(c.id)}>
            {c.name}
            {g.isSm ? ` (lv ${c.level})` : ''}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Press a skill's action button: choose a target and say what you're trying. */
export function UseSkillDialog({
  creatureId,
  skillId,
  initialTarget,
  onClose,
}: {
  creatureId: bigint;
  skillId: bigint;
  initialTarget?: bigint;
  onClose: () => void;
}) {
  const g = useGame();
  const sheet = useCreatureSheet(creatureId);
  const def = g.skillById.get(skillId);
  const level = sheet.skills.find(s => s.row.skillId === skillId)?.row.level ?? 0;
  const [target, setTarget] = useState(initialTarget !== undefined ? String(initialTarget) : '0');
  const [note, setNote] = useState('');
  if (!def) return null;
  const info = skillInfo(def);
  const cost = costsFor(info.spec, level, sheet.statLevels, k => g.settings.get(k)?.value ?? 1, !!sheet.encounter);
  const needsTarget = info.needsTarget;
  const costs = [cost.ap && `${cost.ap} AP`, cost.mp && `${cost.mp} MP`, cost.stamina && `${cost.stamina} Stamina`].filter(Boolean);
  const asksSm = info.spec.onUse.some(s => s.kind === 'ask_sm');

  const submit = async () => {
    await g.call(conn =>
      conn.reducers.useSkill({ creatureId, skillId, targetId: info.targeted ? BigInt(target) : 0n, note: note.trim() })
    );
    onClose();
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {def.name} <span className="text-primary">Lv. {level || "?"}</span>
          </DialogTitle>
          <DialogDescription>
            {def.description && !/[.!?]$/.test(def.description.trim()) ? `${def.description.trim()}.` : def.description}
            {costs.length > 0 && ` Costs ${costs.join(', ')}.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {info.targeted && (
            <div className="space-y-1">
              <Label>Target{needsTarget ? '' : ' (optional)'}</Label>
              <CreaturePicker value={target} onChange={setTarget} exclude={creatureId} />
            </div>
          )}
          {asksSm && (
            <div className="space-y-1">
              <Label>What are you trying to do?</Label>
              <Input value={note} onChange={e => setNote(e.target.value)} placeholder={`What do you do with ${def.name}?`} />
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {info.attack
              ? info.area
                ? 'Everyone in the area gets to defend or take it.'
                : 'The target gets to defend or take it.'
              : info.covert
                ? `${def.name} is covert. The target only finds out if their Awareness beats your Obscurity.`
                : info.reveal
                  ? 'The target is asked whether to share. Obscurity is Fated either way.'
                  : info.message
                    ? 'Opens a private link you can both message through.'
                    : info.heal && !asksSm
                      ? 'Restores the target (or you, with no target).'
                      : g.isSm
                    ? 'Logged for the encounter.'
                    : 'The System Master gets a pop-up to accept, decline or roll Fate.'}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={needsTarget && target === '0'}>
            Use {def.name}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A Fate roll on a skill or stat: 1..target level, succeed at or under your level. */
export function FateDialog({
  creatureId,
  skillId,
  statId,
  onClose,
}: {
  creatureId: bigint;
  skillId?: bigint;
  statId?: bigint;
  onClose: () => void;
}) {
  const g = useGame();
  const sheet = useCreatureSheet(creatureId);
  const [target, setTarget] = useState('10');
  const [opponent, setOpponent] = useState('0');
  const [note, setNote] = useState('');
  const name = skillId ? g.skillById.get(skillId)?.name : statId ? g.statById.get(statId)?.name : '?';
  const level = skillId
    ? (sheet.skills.find(s => s.row.skillId === skillId)?.row.level ?? 0)
    : (sheet.stats.find(s => s.def.id === statId)?.row?.level ?? 1);
  const t = Math.max(1, Number(target) || 1);
  const chance = Math.min(100, Math.round((level / t) * 100));

  const onOpponent = (v: string) => {
    setOpponent(v);
    const opp = g.creatureById.get(BigInt(v));
    if (opp) setTarget(String(opp.level));
  };

  const opp = opponent !== '0' ? g.creatureById.get(BigInt(opponent)) : undefined;
  // Players don't set their own challenge: against a creature it's that creature's
  // level, otherwise the SM sets it while the dice spin.
  const playerFlat = !g.isSm && !opp;

  const submit = async () => {
    await g.call(conn =>
      playerFlat
        ? conn.reducers.askFate({ creatureId, skillId: skillId ?? 0n, statId: statId ?? 0n, note: note.trim() })
        : conn.reducers.fateRoll({
            creatureId,
            skillId: skillId ?? 0n,
            statId: statId ?? 0n,
            targetLevel: g.isSm ? t : (opp?.level ?? t),
            opponentId: BigInt(opponent),
            note: note.trim(),
          })
    );
    onClose();
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Fate roll: {name} <span className="text-primary">Lv. {level || "?"}</span>
          </DialogTitle>
          <DialogDescription>
            {playerFlat
              ? 'Say what you are trying. The System Master sets the challenge while the dice spin.'
              : `Rolls 1 to the challenge level. You succeed on ${level} or under.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label>Against a creature (optional)</Label>
            <CreaturePicker value={opponent} onChange={onOpponent} exclude={creatureId} />
          </div>
          {g.isSm && (
            <div className="space-y-1">
              <Label>Challenge level</Label>
              <Input type="number" min={1} value={target} onChange={e => setTarget(e.target.value)} />
            </div>
          )}
          <div className="space-y-1">
            <Label>What are you trying?</Label>
            <Input value={note} onChange={e => setNote(e.target.value)} placeholder="What are you trying? e.g. climb the wall" />
          </div>
          {!playerFlat && (
            <p className="text-sm">
              Chance: <span className="font-semibold text-primary">{chance}%</span>
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit}>
            Roll Fate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
