import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useCreatureSheet, useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';
import { costsFor, skillInfo } from '@/game/skills';
import type { Detail } from './DetailPanel';
import { CreaturePicker, UseSkillDialog } from './SkillDialogs';

/**
 * The actions table in the status window: Item | Action | Cost, one row per
 * skill. Attacks go straight at the target; anything else opens the Use dialog.
 * Click a token on the map to make it the target.
 */
export function ActionsTable({
  creatureId,
  targetId,
  onTarget,
  onDetail,
}: {
  creatureId: bigint;
  targetId?: bigint;
  onTarget: (id: bigint | undefined) => void;
  onDetail?: (d: Detail) => void;
}) {
  const g = useGame();
  const sheet = useCreatureSheet(creatureId);
  const [dialogFor, setDialogFor] = useState<{ skillId: bigint; name: string } | null>(null);
  const c = sheet.creature;
  if (!c) return null;
  const target = targetId !== undefined && targetId !== creatureId ? g.creatureById.get(targetId) : undefined;
  const setting = (key: string) => g.settings.get(key)?.value ?? 1;

  // Passive skills (grants, revokes, hooks) have nothing to press. A skill with actions gets a row for each.
  const actions = sheet.skills
    .flatMap(({ row, def }) => skillInfo(def).actions.map(name => ({ row, def: def!, name, info: skillInfo(def, name) })))
    .map(({ row, def: d, name, info }) => {
      const level = row.level;
      // Level hidden (no Appraisal): the System knows the cost, you don't.
      const known = level > 0;
      const cost = known ? costsFor(info.act, level, sheet.statLevels, setting, !!sheet.encounter) : { ap: 0, mp: 0, stamina: 0 };
      const blocked = !c.alive
        ? `${c.name} is dead.`
        : c.hp <= 0
          ? `${c.name} can't act at zero HP.`
          : cost.ap > c.ap
            ? `Needs ${cost.ap} AP, ${c.name} has ${c.ap}.`
            : cost.mp > c.mp
              ? `Needs ${cost.mp} MP, ${c.name} has ${c.mp}.`
              : cost.stamina > c.stamina
                ? `Needs ${cost.stamina} Stamina, ${c.name} has ${c.stamina}.`
                : info.attack && info.needsTarget && !target
                  ? 'Pick a target first.'
                  : '';
      // "Sword | Sword" reads oddly, so a skill named after its item is just the attack.
      const label = name || (info.item && info.item.toLowerCase() === d.name.toLowerCase() ? (info.attack ? 'Attack' : 'Use') : d.name);
      const costs = !known ? '?' : [cost.ap && `${cost.ap} AP`, cost.mp && `${cost.mp} MP`, cost.stamina && `${cost.stamina} ST`].filter(Boolean).join(', ') || 'free';
      return { def: d, name, info, level, item: info.item || '—', action: label, costs, blocked };
    })
    // Attacks first, then by item, then by name.
    .sort(
      (a, b) =>
        Number(b.info.attack) - Number(a.info.attack) ||
        Number(!a.info.item) - Number(!b.info.item) ||
        a.item.localeCompare(b.item) ||
        a.action.localeCompare(b.action)
    );

  const act = (skillId: bigint, name: string, quick: boolean) => {
    if (quick && target) {
      void g.call(conn => conn.reducers.useSkill({ creatureId, skillId, action: name, targetId: target.id, choices: [], note: '' }));
    } else {
      setDialogFor({ skillId, name });
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Actions</h3>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">Target</span>
          <div className="w-40">
            <CreaturePicker
              value={target ? String(target.id) : '0'}
              onChange={v => onTarget(v === '0' ? undefined : BigInt(v))}
              exclude={creatureId}
            />
          </div>
        </div>
      </div>
      {actions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{c.name} has nothing to do yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="pb-1 font-medium">Item</th>
              <th className="pb-1 font-medium">Action</th>
              <th className="pb-1 font-medium">Cost</th>
            </tr>
          </thead>
          <tbody>
            {actions.map(a => (
              <tr key={`${a.def.id}:${a.name}`} className={cn('border-t border-border/50', a.blocked && 'text-muted-foreground')}>
                <td className="py-1">
                  {a.info.item ? (
                    <button className="hover:text-primary hover:underline" onClick={() => onDetail?.({ kind: 'item', name: a.info.item })}>
                      {a.item}
                    </button>
                  ) : (
                    a.item
                  )}
                </td>
                <td className="py-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      {/* The span keeps the tooltip working on a disabled button. */}
                      <span>
                        <Button
                          size="xs"
                          variant={a.info.attack ? 'default' : 'outline'}
                          disabled={!!a.blocked}
                          aria-label={`Use ${a.def.name}`}
                          className={cn(a.blocked && 'pointer-events-none')}
                          onClick={() => act(a.def.id, a.name, a.info.attack && a.info.act.choose.length === 0)}
                        >
                          {a.action}
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {a.blocked ||
                        (a.info.attack && target
                          ? `${a.def.name} (level ${a.level || '?'}) on ${target.name}${a.info.area ? ' and everyone near' : ''}. They defend or take it.`
                          : `${a.def.name} (level ${a.level || '?'}): ${a.def.description || 'use it'}`)}
                    </TooltipContent>
                  </Tooltip>
                </td>
                <td className="py-1 tabular-nums">{a.costs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {dialogFor !== null && (
        <UseSkillDialog creatureId={creatureId} skillId={dialogFor.skillId} action={dialogFor.name} initialTarget={target?.id} onClose={() => setDialogFor(null)} />
      )}
    </div>
  );
}
