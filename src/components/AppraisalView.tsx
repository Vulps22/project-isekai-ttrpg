import { useState } from 'react';
import { Eye } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { useGame } from '@/game/GameContext';
import { fmt } from '@/lib/utils';

interface Snapshot {
  basics?: { name: string; species: string; age: string; className: string; titles: string[]; level: number };
  stats?: Array<{ name: string; level: number; xp?: number }>;
  skills?: Array<{ name: string; level: number; xp?: number }>;
}

const HIDDEN = '????';

function Hidden() {
  return <span className="tracking-widest text-muted-foreground/70">{HIDDEN}</span>;
}

function Heading({ children, tag }: { children: string; tag?: React.ReactNode }) {
  return (
    <h3 className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
      {children} {tag}
    </h3>
  );
}

/**
 * Someone else's status window, as your last Appraisal or Insight saw it.
 * Laid out like your own sheet: anything you haven't seen reads "????".
 */
export function AppraisalView({ creatureId, asId }: { creatureId: bigint; asId?: bigint }) {
  const g = useGame();
  const c = g.creatureById.get(creatureId);
  const myCreatures = g.creatures.filter(x => g.controls(x) && x.id !== creatureId);
  const [viewer, setViewer] = useState(() =>
    asId !== undefined && asId !== creatureId ? String(asId) : myCreatures[0] ? String(myCreatures[0].id) : ''
  );
  const last = [...g.appraisals].filter(a => a.targetId === creatureId).sort((a, b) => Number(b.id - a.id))[0];
  if (!c) return null;
  const snap: Snapshot = last ? JSON.parse(last.snapshot) : {};
  const b = snap.basics;
  // One badge for the whole sheet: shared by the target, or seen through them.
  const tag = () =>
    last?.revealed.length ? (
      <Badge variant="outline" className="border-emerald-400/50 text-emerald-300">Revealed</Badge>
    ) : last?.perceived.length ? (
      <Badge variant="outline" className="border-violet-400/50 text-violet-300">Perceived</Badge>
    ) : null;

  const viewerId = viewer ? BigInt(viewer) : undefined;
  const skillOf = (role: string) =>
    viewerId !== undefined
      ? g.creatureSkills.find(r => r.creatureId === viewerId && g.skillById.get(r.skillId)?.role === role)
      : undefined;
  const appraisal = skillOf('appraisal');
  const insight = skillOf('insight');
  const use = (skillId: bigint) =>
    g.call(conn => conn.reducers.useSkill({ creatureId: viewerId!, skillId, targetId: creatureId, note: '' }));

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted text-xl font-bold text-primary">
          {c.tokenUrl ? <img src={c.tokenUrl} alt="" className="size-full object-cover" /> : '?'}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-lg font-bold tracking-wide">{b?.name ?? c.name}</h2>
            <span className="font-semibold text-primary">Lv. {b ? b.level : <Hidden />}</span>
            {tag()}
          </div>
          <div className="text-sm text-muted-foreground">
            {b ? [b.species, b.className, b.age && `age ${b.age}`].filter(Boolean).join(' · ') || 'Unknown' : <Hidden />}
          </div>
          {b && b.titles.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {b.titles.map(t => (
                <Badge key={t} variant="outline" className="border-primary/40 text-primary">{t}</Badge>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-1 text-xs">
        {['HP', 'MP', 'STAMINA'].map(p => (
          <div key={p} className="flex items-center gap-2">
            <span className="w-14 font-semibold tracking-wider text-muted-foreground">{p}</span>
            <span className="flex-1"><Hidden /></span>
          </div>
        ))}
      </div>

      <p className="text-xs text-muted-foreground">
        {last
          ? `${last.skillName}: rolled ${last.roll} of ${last.ceiling}. ${last.success ? 'Obscurity failed to hide it.' : 'Obscurity held.'}`
          : `You haven't appraised ${c.name} yet.`}
      </p>

      <Separator />

      <div>
        <Heading>Stats</Heading>
        <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-sm">
          {g.stats.map(def => {
            const s = snap.stats?.find(x => x.name === def.name);
            return (
              <div key={String(def.id)} className="flex items-center justify-between">
                <span>{def.name}</span>
                {s ? (
                  <span className="font-semibold tabular-nums text-primary">
                    {s.level}
                    {s.xp !== undefined && <span className="ml-1 text-xs text-muted-foreground">{fmt(s.xp, 1)} XP</span>}
                  </span>
                ) : (
                  <Hidden />
                )}
              </div>
            );
          })}
        </div>
      </div>

      <Separator />

      <div>
        <Heading>Skills</Heading>
        {snap.skills ? (
          <div className="space-y-0.5 text-sm">
            {snap.skills.map(s => (
              <div key={s.name} className="flex justify-between">
                <span>{s.name}</span>
                <span className="font-semibold tabular-nums text-primary">
                  {s.level}
                  {s.xp !== undefined && <span className="ml-1 text-xs text-muted-foreground">{fmt(s.xp, 1)} XP</span>}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-0.5 text-sm">
            {g.creatureSkills
              .filter(r => r.creatureId === creatureId)
              .map(r => (
                <div key={String(r.id)} className="flex justify-between">
                  <Hidden />
                  <Hidden />
                </div>
              ))}
          </div>
        )}
      </div>

      {myCreatures.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <Select value={viewer} onValueChange={setViewer}>
            <SelectTrigger className="w-40">
              <SelectValue placeholder="As…" />
            </SelectTrigger>
            <SelectContent>
              {myCreatures.map(m => (
                <SelectItem key={String(m.id)} value={String(m.id)}>{m.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" disabled={!appraisal} onClick={() => appraisal && use(appraisal.skillId)}>
            <Eye /> Appraise
          </Button>
          <Button size="sm" variant="ghost" disabled={!insight} onClick={() => insight && use(insight.skillId)}>
            Insight
          </Button>
        </div>
      )}
    </div>
  );
}
