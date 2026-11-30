import { useState } from 'react';
import { Eye } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useGame } from '@/game/GameContext';

interface Snapshot {
  basics?: { name: string; species: string; age: string; className: string; titles: string[]; level: number };
  stats?: Array<{ name: string; level: number; xp?: number }>;
  skills?: Array<{ name: string; level: number; xp?: number }>;
}

/**
 * Someone else's creature: you only see what your last Appraisal or Insight
 * showed you, split into Revealed (shared) and Perceived (seen through Obscurity).
 */
export function AppraisalView({ creatureId }: { creatureId: bigint }) {
  const g = useGame();
  const c = g.creatureById.get(creatureId);
  const myCreatures = g.creatures.filter(x => g.controls(x) && x.id !== creatureId);
  const [viewer, setViewer] = useState(() => (myCreatures[0] ? String(myCreatures[0].id) : ''));
  const last = [...g.appraisals].filter(a => a.targetId === creatureId).sort((a, b) => Number(b.id - a.id))[0];
  if (!c) return null;
  const snap: Snapshot = last ? JSON.parse(last.snapshot) : {};
  const tag = (section: string) =>
    last?.revealed.includes(section) ? (
      <Badge variant="outline" className="border-emerald-400/50 text-emerald-300">Revealed</Badge>
    ) : last?.perceived.includes(section) ? (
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
    <div className="system-panel p-4 space-y-3">
      <div className="flex items-center gap-3">
        <div className="grid size-12 place-items-center overflow-hidden rounded-lg bg-muted text-lg font-bold">
          {c.tokenUrl ? <img src={c.tokenUrl} alt="" className="size-full object-cover" /> : '?'}
        </div>
        <div>
          <h2 className="font-bold">{snap.basics?.name ?? c.name}</h2>
          <p className="text-sm text-muted-foreground">
            {snap.basics ? `Lv. ${snap.basics.level} · ${[snap.basics.species, snap.basics.className].filter(Boolean).join(' · ')}` : 'Status window hidden'}
          </p>
        </div>
      </div>

      {last ? (
        <div className="space-y-2 text-sm">
          <p className="text-xs text-muted-foreground">
            {last.skillName}: rolled {last.roll} of {last.ceiling}. {last.success ? 'Obscurity failed to hide it.' : 'Obscurity held.'}
          </p>
          {snap.basics && (
            <div className="flex items-center gap-2">
              {tag('basics')} {snap.basics.age && `Age ${snap.basics.age}`}
              {snap.basics.titles.map(t => <Badge key={t} variant="outline">{t}</Badge>)}
            </div>
          )}
          {snap.stats && (
            <div>
              <div className="mb-1 flex items-center gap-2 text-xs uppercase tracking-widest text-muted-foreground">Stats {tag('stats')}</div>
              <div className="grid grid-cols-2 gap-x-4">
                {snap.stats.map(s => (
                  <div key={s.name} className="flex justify-between">
                    <span>{s.name}</span>
                    <span className="font-semibold text-primary">
                      {s.level}
                      {s.xp !== undefined && <span className="ml-1 text-xs text-muted-foreground">{s.xp} XP</span>}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {snap.skills && (
            <div>
              <div className="mb-1 flex items-center gap-2 text-xs uppercase tracking-widest text-muted-foreground">Skills {tag('skills')}</div>
              {snap.skills.map(s => (
                <div key={s.name} className="flex justify-between">
                  <span>{s.name}</span>
                  <span className="font-semibold text-primary">
                    {s.level}
                    {s.xp !== undefined && <span className="ml-1 text-xs text-muted-foreground">{s.xp} XP</span>}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">You haven't appraised {c.name} yet.</p>
      )}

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
