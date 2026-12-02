import { costsFor, evalFor, skillInfo } from '@/game/skills';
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
  const onScene = new Set(g.sceneTokens.filter(t => t.sceneId === g.scene?.id).map(t => t.creatureId));
  const options = g.creatures.filter(c => c.id !== exclude && (onScene.has(c.id) || g.controls(c) || g.isSm));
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
  action = '',
  initialTarget,
  onClose,
}: {
  creatureId: bigint;
  skillId: bigint;
  /** Which of the skill's actions ('' for the skill itself). */
  action?: string;
  initialTarget?: bigint;
  onClose: () => void;
}) {
  const g = useGame();
  const sheet = useCreatureSheet(creatureId);
  const def = g.skillById.get(skillId);
  const level = sheet.skills.find(s => s.row.skillId === skillId)?.row.level ?? 0;
  const [target, setTarget] = useState(initialTarget !== undefined ? String(initialTarget) : '0');
  const [note, setNote] = useState('');
  const [picks, setPicks] = useState<Record<string, string>>({});
  if (!def) return null;
  const info = skillInfo(def, action);
  const limits = info.act.choose.map(ch => ({
    name: ch.name,
    min: evalFor(ch.min, level, sheet.statLevels, 0),
    max: evalFor(ch.max, level, sheet.statLevels, level),
  }));
  const chosen = Object.fromEntries(limits.map(l => [l.name, Number(picks[l.name] ?? l.min) || 0]));
  const cost = costsFor(info.act, level, sheet.statLevels, k => g.settings.get(k)?.value ?? 1, !!sheet.encounter, chosen);
  const needsTarget = info.needsTarget;
  const costs = [cost.ap && `${cost.ap} AP`, cost.mp && `${cost.mp} MP`, cost.stamina && `${cost.stamina} Stamina`].filter(Boolean);
  const asksSm = info.asksSm || info.fateSm;
  const badPick = limits.some(l => chosen[l.name] < l.min || chosen[l.name] > l.max);
  const title = action ? `${def.name}: ${action}` : def.name;

  const submit = async () => {
    await g.call(conn =>
      conn.reducers.useSkill({
        creatureId,
        skillId,
        action,
        targetId: info.targeted ? BigInt(target) : 0n,
        choices: limits.map(l => chosen[l.name]),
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
            {title} <span className="text-primary">Lv. {level || "?"}</span>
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
          {limits.map(l => (
            <div key={l.name} className="space-y-1">
              <Label className="capitalize">{l.name.replace(/_/g, ' ')} ({l.min} to {l.max})</Label>
              <Input
                type="number"
                min={l.min}
                max={l.max}
                step="any"
                value={picks[l.name] ?? String(l.min)}
                onChange={e => setPicks(p => ({ ...p, [l.name]: e.target.value }))}
              />
            </div>
          ))}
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
                : info.reveal && info.fate
                  ? 'The target is asked whether to share. Then your skill is Fated against their Obscurity for the rest.'
                  : info.reveal
                    ? 'The target is asked whether to share.'
                  : info.link
                    ? 'The target is asked whether to form a mind link.'
                  : info.fateSm
                    ? 'The System Master sets the challenge, then the System rolls.'
                  : info.hides
                    ? 'Everyone around is checked for whether they can still see you.'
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
          <Button onClick={submit} disabled={(needsTarget && target === '0') || badPick}>
            Use {action || def.name}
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

  // Players don't set their own challenge: the SM sets it while the dice spin.
  const playerFlat = !g.isSm;

  const submit = async () => {
    await g.call(conn =>
      playerFlat
        ? conn.reducers.askFate({ creatureId, skillId: skillId ?? 0n, statId: statId ?? 0n, opponentId: BigInt(opponent), note: note.trim() })
        : conn.reducers.fateRoll({
            creatureId,
            skillId: skillId ?? 0n,
            statId: statId ?? 0n,
            targetLevel: t,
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
            <CreaturePicker value={opponent} onChange={setOpponent} exclude={creatureId} />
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
