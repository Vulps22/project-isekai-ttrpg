import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useCreatureSheet, useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';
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
  const [dialogFor, setDialogFor] = useState<bigint | null>(null);
  const c = sheet.creature;
  if (!c) return null;
  const target = targetId !== undefined && targetId !== creatureId ? g.creatureById.get(targetId) : undefined;
  const setting = (key: string) => g.settings.get(key)?.value ?? 1;

  const actions = sheet.skills
    .filter(s => s.def!.role !== 'luck')
    .map(({ row, def }) => {
      const d = def!;
      const level = row.level;
      const free = d.role === 'appraisal' || d.role === 'insight';
      const ap = sheet.encounter && !free ? level * setting('ap_cost_per_level') : 0;
      const mp = d.usesMana && !free ? level * setting('mana_cost_per_level') : 0;
      const st = d.usesStamina && !free ? level * setting('stamina_cost_per_level') : 0;
      const blocked = !c.alive
        ? `${c.name} is dead.`
        : c.hp <= 0
          ? `${c.name} can't act at zero HP.`
          : ap > c.ap
            ? `Needs ${ap} AP, ${c.name} has ${c.ap}.`
            : mp > c.mp
              ? `Needs ${mp} MP, ${c.name} has ${c.mp}.`
              : st > c.stamina
                ? `Needs ${st} Stamina, ${c.name} has ${c.stamina}.`
                : d.dealsDamage && !target
                  ? 'Pick a target first.'
                  : '';
      // "Sword | Sword" reads oddly, so a skill named after its item is just the attack.
      const action = d.item && d.item.toLowerCase() === d.name.toLowerCase() ? (d.dealsDamage ? 'Attack' : 'Use') : d.name;
      const costs = [ap && `${ap} AP`, mp && `${mp} MP`, st && `${st} ST`].filter(Boolean).join(', ') || 'free';
      return { def: d, level, item: d.item || '—', action, costs, blocked };
    })
    // Attacks first, then by item, then by name.
    .sort(
      (a, b) =>
        Number(b.def.dealsDamage) - Number(a.def.dealsDamage) ||
        Number(!a.def.item) - Number(!b.def.item) ||
        a.item.localeCompare(b.item) ||
        a.action.localeCompare(b.action)
    );

  const act = (skillId: bigint, dealsDamage: boolean) => {
    if (dealsDamage && target) {
      void g.call(conn => conn.reducers.useSkill({ creatureId, skillId, targetId: target.id, note: '' }));
    } else {
      setDialogFor(skillId);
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
              <tr key={String(a.def.id)} className={cn('border-t border-border/50', a.blocked && 'text-muted-foreground')}>
                <td className="py-1">
                  {a.def.item ? (
                    <button className="hover:text-primary hover:underline" onClick={() => onDetail?.({ kind: 'item', name: a.def.item })}>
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
                          variant={a.def.dealsDamage ? 'default' : 'outline'}
                          disabled={!!a.blocked}
                          aria-label={`Use ${a.def.name}`}
                          className={cn(a.blocked && 'pointer-events-none')}
                          onClick={() => act(a.def.id, a.def.dealsDamage)}
                        >
                          {a.action}
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {a.blocked ||
                        (a.def.dealsDamage
                          ? `${a.def.name} (level ${a.level}) on ${target?.name}. They defend or take it.`
                          : `${a.def.name} (level ${a.level}): ${a.def.description || 'use it'}`)}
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
        <UseSkillDialog creatureId={creatureId} skillId={dialogFor} initialTarget={target?.id} onClose={() => setDialogFor(null)} />
      )}
    </div>
  );
}
