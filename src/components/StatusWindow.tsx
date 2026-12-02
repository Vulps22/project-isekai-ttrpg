import { skillInfo } from '@/game/skills';
import { useState } from 'react';
import { Dices, Eye, Swords, Zap } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useCreatureSheet, useGame } from '@/game/GameContext';
import { cn, fmt } from '@/lib/utils';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ActionsTable } from './ActionsTable';
import { moveCost, pathMetres, toPoints } from '@/game/moves';
import type { Detail } from './DetailPanel';
import { FateDialog } from './SkillDialogs';
import { SmSheetActions } from './SmSheetActions';

function Bar({ label, value, max, className, pending = 0 }: { label: string; value: number; max: number; className: string; pending?: number }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const after = max > 0 ? Math.max(0, Math.min(100, ((value - pending) / max) * 100)) : 0;
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-14 font-semibold tracking-wider text-muted-foreground">{label}</span>
      <div className="relative h-3 flex-1 overflow-hidden rounded-sm bg-muted">
        <div className={cn('h-full transition-all', className, pending > 0 && 'opacity-40')} style={{ width: `${pct}%` }} />
        {pending > 0 && <div className={cn('absolute inset-y-0 left-0 transition-all', className)} style={{ width: `${after}%` }} />}
      </div>
      <span className="w-24 text-right tabular-nums">
        {pending > 0 ? <span className="text-amber-300">{fmt(value - pending, 2)}</span> : fmt(value, 2)} / {fmt(max, 2)}
      </span>
    </div>
  );
}

/** What the Health sense shows for each band the server sends (0 to 4). */
const HEALTH_WORDS = ['Down', 'Badly hurt', 'Hurt', 'Scratched', 'Unhurt'];

/** The status window: the System's replacement for a character sheet. */
export function StatusWindow({
  creatureId,
  targetId,
  onTarget,
  onDetail,
}: {
  creatureId: bigint;
  targetId?: bigint;
  onTarget?: (id: bigint | undefined) => void;
  /** Opens a skill or item in the panel beside the map. */
  onDetail?: (d: Detail) => void;
}) {
  // The SM panel has no map to click, so it keeps its own target.
  const [ownTarget, setOwnTarget] = useState<bigint>();
  const g = useGame();
  const sheet = useCreatureSheet(creatureId);
  const [fateFor, setFateFor] = useState<{ skillId?: bigint; statId?: bigint } | null>(null);
  const c = sheet.creature;
  if (!c) return null;
  const mine = g.controls(c);
  const effects = g.effects.filter(e => e.creatureId === c.id);
  // Stamina the planned move would cost, if it were done now.
  const plan = g.movePlans.find(p => p.creatureId === c.id);
  const planScene = plan && g.scenes.find(s => s.id === plan.sceneId);
  const planTok = plan && g.sceneTokens.find(t => t.sceneId === plan.sceneId && t.creatureId === c.id);
  const plannedStamina =
    plan && planScene && planTok ? moveCost(g, c.id, pathMetres(planScene, planTok, toPoints(plan.path))).stamina : 0;
  // Items are labels on skills for now: each item and what it lets you do.
  const items = [...sheet.skills.reduce((m, s) => {
    // An item shows only if this creature knows it has it (entity.sheet.items.<item>).
    if (s.def!.item && g.sees(c.id, 'items', s.def!.item)) m.set(s.def!.item, [...(m.get(s.def!.item) ?? []), s.def!.name]);
    return m;
  }, new Map<string, string[]>())].sort((a, b) => a[0].localeCompare(b[0]));
  const ownerName = c.owner ? g.players.find(p => p.identity.toHexString() === c.owner!.toHexString())?.name : undefined;

  return (
    <div className="system-panel p-4 space-y-3">
      <div className="flex items-start gap-3">
        {c.tokenUrl ? (
          <img src={c.tokenUrl} alt="" className="size-14 rounded-lg object-cover ring-1 ring-primary/40" />
        ) : (
          <div className="grid size-14 place-items-center rounded-lg bg-muted text-xl font-bold text-primary">
            {c.name.slice(0, 1)}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-lg font-bold tracking-wide">{c.name || '???'}</h2>
            <span className="text-primary font-semibold">Lv. {c.level > 0 ? c.level : '?'}</span>
            {!c.alive && <Badge variant="destructive">Dead</Badge>}
            {c.alive && c.maxHp !== -1 && c.hp <= 0 && <Badge variant="destructive">0 HP · {c.zeroHpTurns} turns</Badge>}
          </div>
          <div className="text-sm text-muted-foreground">
            {[c.species, c.className, c.age && `age ${c.age}`].filter(Boolean).join(' · ') || 'Unknown'}
            {g.isSm && <span> · {ownerName ? `played by ${ownerName}` : 'SM controlled'}</span>}
          </div>
          {c.titles.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {c.titles.map(t => (
                <Badge key={t} variant="outline" className="border-primary/40 text-primary">
                  {t}
                </Badge>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-1">
        {/* Each pool shows only if this creature can sense it (hidden pools arrive as -1). */}
        {c.maxHp >= 0 && <Bar label="HP" value={c.hp} max={c.maxHp} className="bg-red-500" />}
        {c.maxHp === -2 && (
          <div className="flex items-center gap-2 text-xs">
            <span className="w-14 font-semibold tracking-wider text-muted-foreground">HEALTH</span>
            <span>{HEALTH_WORDS[c.hp] ?? '?'}</span>
          </div>
        )}
        {c.maxMp >= 0 && <Bar label="MP" value={c.mp} max={c.maxMp} className="bg-sky-500" />}
        {c.maxStamina >= 0 && <Bar label="STAMINA" value={c.stamina} max={c.maxStamina} className="bg-emerald-500" pending={plannedStamina} />}
        {sheet.encounter && c.ap >= 0 && <Bar label="AP" value={c.ap} max={sheet.apMax} className="bg-amber-400" />}
        {c.maxHp === -1 && c.maxMp < 0 && c.maxStamina < 0 && (
          <p className="text-xs text-muted-foreground">HP, MP and Stamina are hidden from you.</p>
        )}
        {effects.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-1">
            {effects.map(e => (
              <Badge key={String(e.id)} variant="outline" className="gap-1 border-violet-400/50 text-violet-300">
                {e.name}
                {g.isSm && (
                  <button
                    className="ml-1 text-muted-foreground hover:text-foreground"
                    title="End this effect"
                    onClick={() => g.call(conn => conn.reducers.endCreatureEffect({ effectId: e.id }))}
                  >
                    ×
                  </button>
                )}
              </Badge>
            ))}
          </div>
        )}
        {(c.disadvantage || g.isSm) && (
          <div
            className={cn(
              'mt-1 flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs',
              c.disadvantage ? 'bg-red-500/15 text-red-300' : 'text-muted-foreground'
            )}
          >
            <span>{c.disadvantage ? 'The next roll is at disadvantage: it fails.' : 'Next roll normal.'}</span>
            {g.isSm && (
              <Button
                size="xs"
                variant={c.disadvantage ? 'secondary' : 'outline'}
                onClick={() => g.call(conn => conn.reducers.setDisadvantage({ creatureId: c.id, on: !c.disadvantage }))}
              >
                {c.disadvantage ? 'Lift disadvantage' : 'Disadvantage next roll'}
              </Button>
            )}
          </div>
        )}
        {c.luckBonus > 0 && (
          <div className="text-xs text-amber-300">−{c.luckBonus} on the next roll (an enemy's Luck backfired)</div>
        )}
      </div>

      <Separator />

      <div>
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Stats</h3>
        {!sheet.stats.some(s => s.row) && <p className="text-xs text-muted-foreground">You can't read these stats.</p>}
        <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-sm">
          {sheet.stats.filter(s => s.row).map(({ def, row }) => (
            <div key={String(def.id)} className="group flex items-center justify-between">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>{def.name}</span>
                </TooltipTrigger>
                <TooltipContent>
                  {def.description || def.name}
                  {row && row.xp >= 0 && ` · ${fmt(row.xp, g.can('entity.xp.fractions') ? 3 : 0)} XP`}
                </TooltipContent>
              </Tooltip>
              <span className="flex items-center gap-1">
                {mine && (
                  <button
                    title={`Fate roll on ${def.name}`}
                    className="opacity-0 transition group-hover:opacity-100 text-muted-foreground hover:text-primary"
                    onClick={() => setFateFor({ statId: def.id })}
                  >
                    <Dices className="size-3.5" />
                  </button>
                )}
                <span className="font-semibold tabular-nums text-primary">{row!.level}</span>
              </span>
            </div>
          ))}
        </div>
      </div>

      <Separator />

      <Tabs defaultValue={mine ? 'actions' : 'skills'}>
        <TabsList className="w-full">
          {mine && <TabsTrigger value="actions">Actions</TabsTrigger>}
          <TabsTrigger value="skills">Skills</TabsTrigger>
          <TabsTrigger value="items">Items</TabsTrigger>
        </TabsList>
        {mine && (
          <TabsContent value="actions" className="pt-2">
            <ActionsTable
              creatureId={c.id}
              targetId={onTarget ? targetId : ownTarget}
              onTarget={onTarget ?? setOwnTarget}
              onDetail={onDetail}
            />
          </TabsContent>
        )}
        <TabsContent value="skills" className="pt-2">
          {sheet.skills.length === 0 && <p className="text-sm text-muted-foreground">No skills yet.</p>}
          <div className="space-y-1">
            {sheet.skills.map(({ row, def, feeds }) => (
              <div key={String(row.id)} className="flex items-center gap-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <button className="font-medium hover:text-primary hover:underline" onClick={() => onDetail?.({ kind: 'skill', id: def!.id })}>
                      {def!.name}
                    </button>
                    <span className="tabular-nums text-primary font-semibold">{row.level > 0 ? row.level : '?'}</span>
                    {skillInfo(def).attack && <Swords className="size-3 text-red-400" />}
                    {skillInfo(def).mana && <Zap className="size-3 text-sky-400" />}
                    {skillInfo(def).reveal && <Eye className="size-3 text-violet-400" />}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {feeds.length ? `feeds ${feeds.join(', ')}` : 'feeds no stats'}
                    {row.xp >= 0 && ` · ${fmt(row.xp, g.can('entity.xp.fractions') ? 3 : 0)} XP`}
                  </div>
                </div>
                {mine && !skillInfo(def).luck && (
                  <div className="flex gap-1">
                    <Button size="xs" variant="ghost" aria-label={`Fate roll ${def!.name}`} title="Fate roll" onClick={() => setFateFor({ skillId: def!.id })}>
                      <Dices />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </TabsContent>
        <TabsContent value="items" className="pt-2">
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No items.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {items.map(([item, names]) => (
                <li key={item} className="flex items-baseline justify-between gap-2">
                  <button className="font-medium hover:text-primary hover:underline" onClick={() => onDetail?.({ kind: 'item', name: item })}>
                    {item}
                  </button>
                  <span className="text-xs text-muted-foreground">{names.join(', ')}</span>
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
      </Tabs>

      {mine && c.alive && c.hp <= 0 && (
        <Button
          className="w-full"
          variant="secondary"
          disabled={c.reviveTried}
          onClick={() => g.call(conn => conn.reducers.reviveWithLuck({ creatureId: c.id }))}
        >
          {c.reviveTried ? 'Luck tried this turn' : 'Use Luck to cling to life'}
        </Button>
      )}

      {g.isSm && <SmSheetActions creatureId={c.id} />}

      {fateFor && (
        <FateDialog creatureId={c.id} skillId={fateFor.skillId} statId={fateFor.statId} onClose={() => setFateFor(null)} />
      )}
    </div>
  );
}
