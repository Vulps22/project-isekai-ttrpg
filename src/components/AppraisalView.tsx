import { sheetPerm, skillDoes } from '@/game/skills';
import { useState } from 'react';
import { Eye } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { useGame } from '@/game/GameContext';
import { cn, fmt } from '@/lib/utils';

interface Snapshot {
  basics?: { name: string; species: string; age: string; className: string };
  level?: number;
  titles?: string[];
  stats?: Array<{ name: string; level: number; xp?: number }>;
  actions?: Array<{ name: string; level: number; xp?: number }>;
  skills?: Array<{ name: string; level: number; xp?: number }>;
  items?: Array<{ name: string }>;
  pools?: { hp: number; maxHp: number; mp: number; maxMp: number; stamina: number; maxStamina: number };
  /** Pools as a fraction full, no numbers (a refused Appraisal). */
  bars?: { hp: number; mp: number; stamina: number };
}

type Section = 'basics' | 'level' | 'titles' | 'pools' | 'bars' | 'stats' | 'actions' | 'skills' | 'items';
/** Fresh from the latest look (shared or seen through), or remembered from an earlier one. */
type Status = 'revealed' | 'perceived' | 'remembered';

const STATUS_STYLE: Record<Status, { badge: string; value: string; label: string }> = {
  revealed: { badge: 'border-emerald-400/50 text-emerald-300', value: 'text-primary', label: 'Revealed' },
  perceived: { badge: 'border-violet-400/50 text-violet-300', value: 'text-primary', label: 'Perceived' },
  remembered: { badge: 'border-amber-400/50 text-amber-300', value: 'text-amber-300', label: 'Remembered' },
};

function StatusBadge({ status }: { status?: Status }) {
  if (!status) return null;
  return (
    <Badge variant="outline" className={STATUS_STYLE[status].badge}>
      {STATUS_STYLE[status].label}
    </Badge>
  );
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

type Row = { name: string; level: number; xp?: number };

function LevelList({ title, known, tone }: { title: string; known: { value?: Row[]; status?: Status }; tone: (s?: Status) => string }) {
  return (
    <div>
      <Heading tag={<StatusBadge status={known.status} />}>{title}</Heading>
      {known.value ? (
        <div className="space-y-0.5 text-sm">
          {known.value.map(s => (
            <div key={s.name} className="flex justify-between">
              <span>{s.name}</span>
              <span className={cn('font-semibold tabular-nums', tone(known.status))}>
                {s.level}
                {s.xp !== undefined && <span className="ml-1 text-xs text-muted-foreground">{fmt(s.xp, 3)} XP</span>}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <Hidden />
      )}
    </div>
  );
}

const HEALTH_WORDS = ['Down', 'Badly hurt', 'Hurt', 'Scratched', 'Unhurt'];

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
  const viewerId = viewer ? BigInt(viewer) : undefined;
  // Every look the chosen creature has had at this one, newest first. Each section
  // shows the newest look that saw it: knowledge isn't forgotten when a later one is refused.
  const looks = [...g.appraisals]
    .filter(a => a.targetId === creatureId && (viewerId === undefined || a.viewerCreatureId === viewerId))
    .sort((a, b) => Number(b.id - a.id))
    .map(a => ({ row: a, snap: JSON.parse(a.snapshot) as Snapshot }));
  const last = looks[0]?.row;
  if (!c) return null;
  const known = <K extends Section>(k: K): { value?: Snapshot[K]; status?: Status } => {
    const i = looks.findIndex(l => l.snap[k] !== undefined);
    if (i < 0) return {};
    const l = looks[i];
    const status: Status = i > 0 ? 'remembered' : l.row.revealed.includes(k) ? 'revealed' : 'perceived';
    return { value: l.snap[k], status };
  };
  const basics = known('basics');
  const pools = known('pools');
  const bars = known('bars');
  const stats = known('stats');
  const skills = known('skills');
  const actions = known('actions');
  const items = known('items');
  const level = known('level');
  const titles = known('titles');
  // What the viewer sees without asking (Sight): read live off the creature.
  const sight = (section: string, field: string) => viewerId !== undefined && g.creatureCan(viewerId, sheetPerm(section, field));
  const seenBasics = [
    sight('basics', 'species') && c.species,
    sight('basics', 'class') && c.className,
    sight('basics', 'age') && c.age && `age ${c.age}`,
  ].filter(Boolean);
  const b = basics.value;
  const levelShown = level.value ?? (sight('basics', 'level') ? c.level : undefined);
  const band = c.maxHp === -2 ? c.hp : c.hp <= 0 ? 0 : c.maxHp > 0 && c.hp < c.maxHp ? (c.hp / c.maxHp > 0.5 ? 3 : c.hp / c.maxHp > 0.25 ? 2 : 1) : 4;
  const tone = (st?: Status) => (st ? STATUS_STYLE[st].value : 'text-primary');

  const skillOf = (role: string) =>
    viewerId !== undefined
      ? g.creatureSkills.find(r => r.creatureId === viewerId && skillDoes(g.skillById.get(r.skillId), role))
      : undefined;
  const appraisal = skillOf('appraisal');
  const insight = skillOf('insight');
  const use = (skillId: bigint) =>
    g.call(conn => conn.reducers.useSkill({ creatureId: viewerId!, skillId, action: '', targetId: creatureId, choices: [], note: '' }));

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted text-xl font-bold text-primary">
          {c.tokenUrl ? <img src={c.tokenUrl} alt="" className="size-full object-cover" /> : '?'}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-lg font-bold tracking-wide">{b?.name ?? c.name}</h2>
            <span className={cn('font-semibold', tone(level.status))}>Lv. {levelShown !== undefined ? levelShown : <Hidden />}</span>
            <StatusBadge status={basics.status ?? (seenBasics.length > 0 ? 'perceived' : undefined)} />
          </div>
          <div className="text-sm text-muted-foreground">
            {b
              ? [b.species, b.className, b.age && `age ${b.age}`].filter(Boolean).join(' · ') || 'Unknown'
              : seenBasics.length > 0
                ? seenBasics.join(' · ')
                : <Hidden />}
          </div>
          {titles.value && titles.value.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {titles.value.map(t => (
                <Badge key={t} variant="outline" className="border-primary/40 text-primary">{t}</Badge>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-1 text-xs">
        {!pools.value && sight('pools', 'health') && !sight('pools', 'hp') && (
          <div className="flex items-center gap-2">
            <span className="w-14 font-semibold tracking-wider text-muted-foreground">HEALTH</span>
            <span>{HEALTH_WORDS[band] ?? '?'}</span>
          </div>
        )}
        {(
          [
            ['HP', 'hp', 'maxHp', 'bg-red-500'],
            ['MP', 'mp', 'maxMp', 'bg-sky-500'],
            ['STAMINA', 'stamina', 'maxStamina', 'bg-emerald-500'],
          ] as const
        ).map(([label, cur, max, color]) => {
          const p = pools.value ?? (sight('pools', cur) && c[max] >= 0 ? c : undefined);
          const bar = !p && bars.value ? bars.value[cur] : undefined;
          const pct = p && p[max] > 0 ? Math.max(0, Math.min(100, (p[cur] / p[max]) * 100)) : bar !== undefined ? bar * 100 : 0;
          if (bar !== undefined) {
            return (
              <div key={label} className="flex items-center gap-2">
                <span className="w-14 font-semibold tracking-wider text-muted-foreground">{label}</span>
                <div className="relative h-3 flex-1 overflow-hidden rounded-sm bg-muted">
                  <div className={cn('h-full', color, bars.status === 'remembered' && 'opacity-50')} style={{ width: `${pct}%` }} />
                </div>
                <span className="w-24" />
              </div>
            );
          }
          return (
            <div key={label} className="flex items-center gap-2">
              <span className="w-14 font-semibold tracking-wider text-muted-foreground">{label}</span>
              {p ? (
                <>
                  <div className="relative h-3 flex-1 overflow-hidden rounded-sm bg-muted">
                    <div className={cn('h-full', color, pools.status === 'remembered' && 'opacity-50')} style={{ width: `${pct}%` }} />
                  </div>
                  <span className={cn('w-24 text-right tabular-nums', pools.status === 'remembered' && 'text-amber-300')}>
                    {fmt(p[cur], 2)} / {fmt(p[max], 2)}
                  </span>
                </>
              ) : (
                <span className="flex-1"><Hidden /></span>
              )}
            </div>
          );
        })}
        {!pools.value && bars.value && <StatusBadge status={bars.status} />}
        {(pools.status ?? bars.status) === 'remembered' && <p className="text-amber-300/80">Remembered: may have changed since.</p>}
      </div>

      <p className="text-xs text-muted-foreground">
        {last
          ? last.ceiling > 0
            ? `${last.skillName}: rolled ${last.roll} of ${last.ceiling}. ${last.success ? 'Obscurity failed to hide it.' : 'Obscurity held.'}`
            : `${last.skillName}: ${last.revealed.length > 0 ? `${c.name} shared it.` : `${c.name} refused.`}`
          : `${myCreatures.find(m => m.id === viewerId)?.name ?? 'You'} hasn't looked at ${c.name} yet.`}
      </p>

      <Separator />

      <div>
        <Heading tag={<StatusBadge status={stats.status} />}>Stats</Heading>
        <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-sm">
          {g.stats.map(def => {
            const s = stats.value?.find(x => x.name === def.name);
            return (
              <div key={String(def.id)} className="flex items-center justify-between">
                <span>{def.name}</span>
                {s ? (
                  <span className={cn('font-semibold tabular-nums', tone(stats.status))}>
                    {s.level}
                    {s.xp !== undefined && <span className="ml-1 text-xs text-muted-foreground">{fmt(s.xp, 3)} XP</span>}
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

      <LevelList title="Actions" known={actions} tone={tone} />
      <Separator />
      <LevelList title="Skills" known={skills} tone={tone} />
      <Separator />
      <div>
        <Heading tag={<StatusBadge status={items.status} />}>Items</Heading>
        {items.value ? (
          items.value.length > 0 ? (
            <div className="space-y-0.5 text-sm">
              {items.value.map((it, i) => <div key={i}>{it.name}</div>)}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">None</p>
          )
        ) : (
          <Hidden />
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
