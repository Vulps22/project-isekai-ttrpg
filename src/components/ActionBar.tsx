import { useState } from 'react';
import { Eye, Swords, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useCreatureSheet, useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';
import { CreaturePicker, UseSkillDialog } from './SkillDialogs';

/**
 * The actions bar: one button per skill for the creature you're acting as.
 * Attacks go straight at the target; everything else opens the Use dialog.
 * Click a token on the map to make it the target.
 */
export function ActionBar({
  actorId,
  targetId,
  onTarget,
}: {
  actorId: bigint;
  targetId?: bigint;
  onTarget: (id: bigint | undefined) => void;
}) {
  const g = useGame();
  const sheet = useCreatureSheet(actorId);
  const [dialogFor, setDialogFor] = useState<bigint | null>(null);
  const c = sheet.creature;
  if (!c) return null;
  const target = targetId !== undefined && targetId !== actorId ? g.creatureById.get(targetId) : undefined;
  const setting = (key: string) => g.settings.get(key)?.value ?? 1;

  const actions = sheet.skills
    .filter(s => s.def!.role !== 'luck')
    .map(({ row, def }) => {
      const level = row.level;
      const ap = sheet.encounter ? level * setting('ap_cost_per_level') : 0;
      const mp = def!.usesMana ? level * setting('mana_cost_per_level') : 0;
      const st = def!.usesStamina ? level * setting('stamina_cost_per_level') : 0;
      const free = def!.role === 'appraisal' || def!.role === 'insight';
      const blocked = !c.alive
        ? `${c.name} is dead.`
        : c.hp <= 0
          ? `${c.name} can't act at zero HP.`
          : !free && ap > c.ap
            ? `Needs ${ap} AP, ${c.name} has ${c.ap}.`
            : !free && mp > c.mp
              ? `Needs ${mp} MP, ${c.name} has ${c.mp}.`
              : !free && st > c.stamina
                ? `Needs ${st} Stamina, ${c.name} has ${c.stamina}.`
                : def!.dealsDamage && !target
                  ? 'Pick a target first.'
                  : '';
      const costs = free ? [] : [ap && `${ap} AP`, mp && `${mp} MP`, st && `${st} ST`].filter(Boolean);
      return { def: def!, level, costs, blocked };
    })
    // Attacks first, then the rest by name.
    .sort((a, b) => Number(b.def.dealsDamage) - Number(a.def.dealsDamage) || a.def.name.localeCompare(b.def.name));

  const act = (skillId: bigint, dealsDamage: boolean) => {
    if (dealsDamage && target) {
      void g.call(conn => conn.reducers.useSkill({ creatureId: actorId, skillId, targetId: target.id, note: '' }));
    } else {
      setDialogFor(skillId);
    }
  };

  return (
    <div className="system-panel space-y-2 p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Actions</span>
        <span className="font-semibold">{c.name}</span>
        {sheet.encounter && (
          <span className="tabular-nums text-amber-300">
            {c.ap} / {sheet.apMax} AP
          </span>
        )}
        <span className="text-muted-foreground">→</span>
        <div className="w-44">
          <CreaturePicker
            value={target ? String(target.id) : '0'}
            onChange={v => onTarget(v === '0' ? undefined : BigInt(v))}
            exclude={actorId}
          />
        </div>
      </div>
      {actions.length === 0 && <p className="text-sm text-muted-foreground">{c.name} has no skills to use.</p>}
      <div className="flex flex-wrap gap-1.5">
        {actions.map(a => (
          <Tooltip key={String(a.def.id)}>
            <TooltipTrigger asChild>
              {/* The span keeps the tooltip working on a disabled button. */}
              <span>
                <Button
                  size="sm"
                  variant={a.def.dealsDamage ? 'default' : 'outline'}
                  disabled={!!a.blocked}
                  aria-label={`Action ${a.def.name}`}
                  className={cn('gap-1.5', a.blocked && 'pointer-events-none')}
                  onClick={() => act(a.def.id, a.def.dealsDamage)}
                >
                  {a.def.dealsDamage && <Swords />}
                  {a.def.usesMana && !a.def.dealsDamage && <Zap />}
                  {(a.def.role === 'appraisal' || a.def.role === 'insight') && <Eye />}
                  {a.def.name}
                  {a.costs.length > 0 && <span className="text-xs opacity-70">{a.costs.join(' · ')}</span>}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {a.blocked ||
                (a.def.dealsDamage
                  ? `Attack ${target?.name} with ${a.def.name} (level ${a.level}). They defend or take it.`
                  : `${a.def.name} (level ${a.level}): ${a.def.description || 'use it'}`)}
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
      {dialogFor !== null && (
        <UseSkillDialog
          creatureId={actorId}
          skillId={dialogFor}
          initialTarget={target?.id}
          onClose={() => setDialogFor(null)}
        />
      )}
    </div>
  );
}
