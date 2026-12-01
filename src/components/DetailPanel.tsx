import { costsFor, skillInfo, statKey } from '@/game/skills';
import { X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useGame } from '@/game/GameContext';
import { AppraisalView } from './AppraisalView';
import { NoteDetail } from './Notes';
import { RuleDetail } from './RuleDetail';

/** Something that isn't me, opened in the panel right of the map. */
export type Detail =
  | { kind: 'creature'; id: bigint }
  | { kind: 'skill'; id: bigint }
  | { kind: 'item'; name: string }
  | { kind: 'note'; id: bigint }
  | { kind: 'rule'; id: string };

/**
 * The "not me" side of the table: an appraised creature, an ability or an
 * item. Closeable; the map takes the space back.
 */
export function DetailPanel({
  detail,
  actorId,
  onOpen,
  onClose,
}: {
  detail: Detail;
  actorId?: bigint;
  onOpen: (d: Detail) => void;
  onClose: () => void;
}) {
  return (
    <div className="system-panel relative p-4">
      <Button size="icon-sm" variant="ghost" className="absolute right-2 top-2" title="Close" onClick={onClose}>
        <X />
      </Button>
      {detail.kind === 'creature' && (
        <AppraisalView key={String(detail.id)} creatureId={detail.id} asId={actorId} />
      )}
      {detail.kind === 'skill' && <SkillDetail skillId={detail.id} actorId={actorId} onOpen={onOpen} />}
      {detail.kind === 'item' && <ItemDetail name={detail.name} actorId={actorId} onOpen={onOpen} />}
      {detail.kind === 'note' && <NoteDetail noteId={detail.id} onGone={onClose} />}
      {detail.kind === 'rule' && <RuleDetail ruleId={detail.id} />}
    </div>
  );
}

function SkillDetail({ skillId, actorId, onOpen }: { skillId: bigint; actorId?: bigint; onOpen: (d: Detail) => void }) {
  const g = useGame();
  const def = g.skillById.get(skillId);
  if (!def) return <p className="text-sm text-muted-foreground">That skill is gone.</p>;
  const row = g.creatureSkills.find(r => r.creatureId === actorId && r.skillId === skillId);
  const feeds = g.links.filter(l => l.skillId === skillId).map(l => g.statById.get(l.statId)?.name ?? '?');
  const info = skillInfo(def);
  // What it costs this creature right now, worked out like the server does.
  const statLevels = new Map<string, number>();
  for (const st of g.stats) {
    const lv = g.creatureStats.find(r => r.creatureId === actorId && r.statId === st.id)?.level ?? 1;
    statLevels.set(statKey(st.name), lv);
    if (st.role) statLevels.set(`stat.${st.role}`, lv);
  }
  const inFight = g.participants.some(p => p.creatureId === actorId && g.encounters.some(e => e.active && e.id === p.encounterId));
  const cost = row && row.level > 0 && !info.passive
    ? costsFor(info.spec, row.level, statLevels, k => g.settings.get(k)?.value ?? 1, inFight)
    : undefined;
  const costText = cost && ([cost.ap && `${cost.ap} AP`, cost.mp && `${cost.mp} MP`, cost.stamina && `${cost.stamina} Stamina`].filter(Boolean).join(', ') || 'free');
  return (
    <div className="space-y-3 pr-8">
      <div>
        <p className="text-xs uppercase tracking-widest text-muted-foreground">Skill</p>
        <h2 className="text-lg font-bold">
          {def.name} {row && row.level > 0 && <span className="text-primary">Lv. {row.level}</span>}
        </h2>
      </div>
      <p>{def.description || 'No description yet.'}</p>
      <div className="flex flex-wrap gap-1">
        {def.item && (
          <Badge variant="outline" className="cursor-pointer" onClick={() => onOpen({ kind: 'item', name: def.item })}>
            {def.item}
          </Badge>
        )}
        {info.attack && <Badge variant="outline" className="border-red-400/50 text-red-300">Attack</Badge>}
        {info.area && <Badge variant="outline" className="border-orange-400/50 text-orange-300">Area</Badge>}
        {info.element && <Badge variant="outline">{info.element}</Badge>}
        {info.mana && <Badge variant="outline" className="border-sky-400/50 text-sky-300">Mana</Badge>}
        {info.stamina && <Badge variant="outline" className="border-emerald-400/50 text-emerald-300">Stamina</Badge>}
        {info.heal && <Badge variant="outline" className="border-emerald-400/50 text-emerald-300">Heal</Badge>}
        {info.covert && <Badge variant="outline" className="border-violet-400/50 text-violet-300">Covert</Badge>}
        {info.message && <Badge variant="outline">Message</Badge>}
        {info.passive && <Badge variant="outline">Passive</Badge>}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Feeds</dt>
        <dd>{feeds.join(', ') || 'no stats'}</dd>
        {costText && (
          <>
            <dt className="text-muted-foreground">Cost</dt>
            <dd>{costText}</dd>
          </>
        )}
        {row && row.xp >= 0 && (
          <>
            <dt className="text-muted-foreground">XP</dt>
            <dd>{row.xp.toFixed(1)}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

function ItemDetail({ name, actorId, onOpen }: { name: string; actorId?: bigint; onOpen: (d: Detail) => void }) {
  const g = useGame();
  const skills = g.skills.filter(s => s.item === name);
  const known = new Set(g.creatureSkills.filter(r => r.creatureId === actorId).map(r => r.skillId));
  return (
    <div className="space-y-3 pr-8">
      <div>
        <p className="text-xs uppercase tracking-widest text-muted-foreground">Item</p>
        <h2 className="text-lg font-bold">{name}</h2>
      </div>
      <p className="text-sm text-muted-foreground">
        Items are just labels on skills for now. This is what {name} lets you do:
      </p>
      <ul className="space-y-1 text-sm">
        {skills.map(s => (
          <li key={String(s.id)}>
            <button className="text-primary hover:underline" onClick={() => onOpen({ kind: 'skill', id: s.id })}>
              {s.name}
            </button>
            {!known.has(s.id) && <span className="ml-2 text-xs text-muted-foreground">(not learnt)</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
