import { useEffect, useMemo, useState } from 'react';
import { Grid3x3, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SceneGridEditor } from '@/components/SceneGridEditor';
import type { Grid } from '@/game/rules';
import { sameId, useGame } from '@/game/GameContext';
import type { Identity } from 'spacetimedb';
import type { Article, Scene, SkillDef, StatDef, TitleDef } from '@/module_bindings/types';
import { knownNames, parseSkillYaml, parseTitleYaml, skillInfo, slug } from '@/game/skills';

const STAT_ROLES = ['', 'vitality', 'intelligence', 'agility', 'recovery', 'resistance', 'obscurity', 'awareness'];
const ROLE_HELP: Record<string, string> = {
  vitality: 'drives HP',
  intelligence: 'drives MP; mana skills feed it',
  agility: 'drives Stamina and AP',
  recovery: 'regenerates pools each round',
  resistance: 'passive armour',
  obscurity: 'hides your window',
  awareness: 'notices Insight',
};

/** A skill in a few words for the list: what it does, grants and answers. */
function summary(def: SkillDef): string[] {
  const i = skillInfo(def);
  const out: string[] = [];
  if (i.passive) out.push('passive');
  if (i.attack) out.push(i.area ? `area attack${i.element ? ` (${i.element})` : ''}` : `attack${i.element ? ` (${i.element})` : ''}`);
  if (i.reveal) out.push(i.covert ? 'covert reveal' : 'reveal');
  if (i.heal) out.push('heal');
  if (i.message) out.push('message');
  if (i.spec.onUse.some(s => s.kind === 'ask_sm')) out.push('asks SM');
  if (i.spec.grants.length) out.push(`grants ${i.spec.grants.length}`);
  if (i.spec.revokes.length) out.push(`revokes ${i.spec.revokes.length}`);
  out.push(...i.hooks);
  if (def.starter) out.push('starter');
  return out;
}

function RolePicker({ value, roles, onChange }: { value: string; roles: string[]; onChange: (v: string) => void }) {
  return (
    <Select value={value || 'none'} onValueChange={v => onChange(v === 'none' ? '' : v)}>
      <SelectTrigger className="w-44">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {roles.map(r => (
          <SelectItem key={r || 'none'} value={r || 'none'}>
            {r ? `${r} (${ROLE_HELP[r]})` : 'No special role'}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function StatRow({ stat }: { stat: StatDef }) {
  const g = useGame();
  const [name, setName] = useState(stat.name);
  const [description, setDescription] = useState(stat.description);
  useEffect(() => { setName(stat.name); setDescription(stat.description); }, [stat.name, stat.description]);
  const save = (role = stat.role) => g.call(conn => conn.reducers.updateStat({ id: stat.id, name, role, description }));
  return (
    <div className="flex items-center gap-2">
      <Input className="w-40" value={name} onChange={e => setName(e.target.value)} onBlur={() => name !== stat.name && save()} />
      <Input className="flex-1" value={description} onChange={e => setDescription(e.target.value)} onBlur={() => description !== stat.description && save()} />
      <RolePicker value={stat.role} roles={STAT_ROLES} onChange={r => save(r)} />
      <Button size="icon-sm" variant="ghost" onClick={() => confirm(`Delete ${stat.name} from every creature?`) && g.call(conn => conn.reducers.deleteStat({ id: stat.id }))}>
        <Trash2 />
      </Button>
    </div>
  );
}

function StatsTab() {
  const g = useGame();
  const [name, setName] = useState('');
  return (
    <div className="space-y-2">
      {g.stats.map(s => <StatRow key={String(s.id)} stat={s} />)}
      <div className="flex gap-2 pt-2">
        <Input className="w-60" placeholder="New stat name" value={name} onChange={e => setName(e.target.value)} />
        <Button disabled={!name.trim()} onClick={async () => { await g.call(conn => conn.reducers.createStat({ name, role: '', description: '' })); setName(''); }}>
          <Plus /> Add stat
        </Button>
      </div>
    </div>
  );
}

const blankSkill = { name: '', description: '', starter: false, yaml: 'on_use:\n  - ask_sm\n' };

/** A reminder of what skill YAML can say, beside the editor. */
const YAML_HELP = `item: Fists                # shown in the actions table
target: one                # one | self | none | any | area(radius)
choose:                    # numbers the player picks on use
  radius: { min: 0, max: level }
costs:                     # AP defaults to level × ap_cost_per_level
  ap: 1
  mana: radius
xp: damage                 # use XP formula; default 1 per use
                           # success, challenge, damage, absorbed, fraction,
                           # attack, distance, staleness, target.<stat role>
defence: true              # offered beside Reaction when defending
grants:                    # or by level:  1: [...]  10: [...]
  - table.messaging
revokes:                   # beat grants (Paralysis)
  - entity.self.move
on_use:                    # what pressing it does, in order
  - attack: { roll: "{stat.strength}d{level}", type: "magic (fire)" }
  - reveal: { show: [basics, stats], ask_target: true, on_refuse: [bars] }  # covert: true
  - fate: { against: target.obscurity, covert: true }     # or against: sm
  - heal: { roll: "{level}d4", pool: hp }
  - message: { minutes: level * 5 }
  - link: { max: 1 }       # permanent mind link, target consents
  - effect: { obscurity: 1 + level/10, hide: obscurity, lasts: turn }
                           # move_limit, move_cost; hide: skill | obscurity
  - ask_sm                 # the SM accepts, declines or rolls Fate
actions:                   # several buttons, each with its own keys
  Mind link: { on_use: [link] }
hooks:                     # called by the game, not pressed
  - luck | defend | initiative | memory | recall
  - resist: heat
  - immune: poison
# No on_use means passive: it only grants, revokes or answers hooks.
# Comparisons and if(a, b, c), log2, ceil, max work in any formula.`;

function SkillEditor({ skill, onDone }: { skill?: SkillDef; onDone: () => void }) {
  const g = useGame();
  const [s, setS] = useState(() =>
    skill ? { name: skill.name, description: skill.description, starter: skill.starter, yaml: skill.yaml } : { ...blankSkill }
  );
  const [links, setLinks] = useState(() =>
    new Map(g.links.filter(l => skill && l.skillId === skill.id).map(l => [l.statId, l.weight]))
  );
  const [help, setHelp] = useState(false);
  const set = <K extends keyof typeof s>(k: K, v: (typeof s)[K]) => setS(p => ({ ...p, [k]: v }));
  const names = useMemo(() => knownNames(g.stats, g.settings.keys()), [g.stats, g.settings]);
  const check = useMemo(() => parseSkillYaml(s.yaml, names), [s.yaml, names]);

  const save = async () => {
    const input = { name: s.name, description: s.description, starter: s.starter, yaml: s.yaml };
    if (skill) {
      const ok = await g.call(async conn => { await conn.reducers.updateSkill({ id: skill.id, input }); return true; });
      if (!ok) return;
      await g.call(conn =>
        conn.reducers.setSkillLinks({ skillId: skill.id, links: [...links].map(([statId, weight]) => ({ statId, weight })) })
      );
    } else {
      const ok = await g.call(async conn => { await conn.reducers.createSkill({ input }); return true; });
      if (!ok) return; // links are set once the new skill exists
    }
    onDone();
  };

  return (
    <div className="system-panel p-4 space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1"><Label>Name</Label><Input value={s.name} onChange={e => set('name', e.target.value)} /></div>
        <div className="space-y-1"><Label>Description</Label><Input value={s.description} onChange={e => set('description', e.target.value)} /></div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={s.starter} onCheckedChange={v => set('starter', !!v)} />
        Every new character starts with it
      </label>
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <Label>What it does (YAML)</Label>
          <Button size="xs" variant="ghost" onClick={() => setHelp(h => !h)}>{help ? 'Hide' : 'Show'} cheat sheet</Button>
        </div>
        <div className={help ? 'grid gap-2 lg:grid-cols-2' : ''}>
          <textarea
            className="min-h-64 w-full rounded-md border border-input bg-transparent p-2 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
            spellCheck={false}
            value={s.yaml}
            onChange={e => set('yaml', e.target.value)}
            onKeyDown={e => {
              // Tab indents rather than leaving the box.
              if (e.key !== 'Tab') return;
              e.preventDefault();
              const el = e.currentTarget;
              const at = el.selectionStart;
              const next = s.yaml.slice(0, at) + '  ' + s.yaml.slice(el.selectionEnd);
              set('yaml', next);
              requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = at + 2; });
            }}
          />
          {help && <pre className="overflow-x-auto rounded-md bg-muted/50 p-2 text-xs leading-relaxed">{YAML_HELP}</pre>}
        </div>
        {check.ok ? (
          <p className="text-xs text-emerald-400">
            Looks good.{' '}
            <span className="text-muted-foreground">
              Maths can read: level, creature.level, {names.filter(n => n.startsWith('stat.')).join(', ')}, setting.…
            </span>
          </p>
        ) : (
          <ul className="list-disc pl-5 text-xs text-red-400">
            {check.errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}
      </div>
      {skill && (
        <div>
          <Label className="mb-1 block">Feeds these stats (weight sets the XP split)</Label>
          <div className="grid grid-cols-3 gap-2">
            {g.stats.map(st => (
              <label key={String(st.id)} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={links.has(st.id)}
                  onCheckedChange={v => setLinks(p => { const n = new Map(p); if (v) n.set(st.id, 1); else n.delete(st.id); return n; })}
                />
                <span className="flex-1">{st.name}</span>
                {links.has(st.id) && (
                  <Input className="h-7 w-16" type="number" step="0.1" min={0} value={links.get(st.id)}
                    onChange={e => setLinks(p => new Map(p).set(st.id, Number(e.target.value) || 0))} />
                )}
              </label>
            ))}
          </div>
        </div>
      )}
      <div className="flex gap-2">
        <Button onClick={save} disabled={!s.name.trim() || !check.ok}>{skill ? 'Save skill' : 'Create skill'}</Button>
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function SkillsTab() {
  const g = useGame();
  const [editing, setEditing] = useState<bigint | 'new' | null>(null);
  if (editing !== null) {
    return <SkillEditor key={String(editing)} skill={editing === 'new' ? undefined : g.skillById.get(editing)} onDone={() => setEditing(null)} />;
  }
  return (
    <div className="space-y-1">
      <Button size="sm" onClick={() => setEditing('new')}><Plus /> New skill</Button>
      {g.skills.map(s => (
        <div key={String(s.id)} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted/50">
          <button className="flex-1 text-left" onClick={() => setEditing(s.id)}>
            <span className="font-medium">{s.name}</span>{' '}
            <span className="text-muted-foreground">
              {summary(s).join(' · ')}
              {' · feeds '}
              {g.links.filter(l => l.skillId === s.id).map(l => g.statById.get(l.statId)?.name).join(', ') || 'nothing'}
            </span>
          </button>
          <Button size="icon-sm" variant="ghost" onClick={() => confirm(`Delete ${s.name}?`) && g.call(conn => conn.reducers.deleteSkill({ id: s.id }))}>
            <Trash2 />
          </Button>
        </div>
      ))}
    </div>
  );
}

const TITLE_HELP = `levels: 2                  # added to the creature's level
skills:                    # a list (level 1) or name: level
  Fireball: 3
grants:
  - table.messaging
revokes:
  - entity.self.move
# Everything a title gives goes when the title is taken away.`;

function YamlBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <textarea
      className="min-h-40 w-full rounded-md border border-input bg-transparent p-2 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
      spellCheck={false}
      value={value}
      onChange={e => onChange(e.target.value)}
      onKeyDown={e => {
        if (e.key !== 'Tab') return;
        e.preventDefault();
        const el = e.currentTarget;
        const at = el.selectionStart;
        onChange(value.slice(0, at) + '  ' + value.slice(el.selectionEnd));
        requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = at + 2; });
      }}
    />
  );
}

function TitleEditor({ title, onDone }: { title?: TitleDef; onDone: () => void }) {
  const g = useGame();
  const [s, setS] = useState(() => (title ? { name: title.name, description: title.description, yaml: title.yaml } : { name: '', description: '', yaml: '' }));
  const [help, setHelp] = useState(false);
  const set = <K extends keyof typeof s>(k: K, v: (typeof s)[K]) => setS(p => ({ ...p, [k]: v }));
  const check = useMemo(() => parseTitleYaml(s.yaml, g.skills.map(k => k.name)), [s.yaml, g.skills]);
  const save = async () => {
    const ok = await g.call(async conn => {
      if (title) await conn.reducers.updateTitle({ id: title.id, input: s });
      else await conn.reducers.createTitle({ input: s });
      return true;
    });
    if (ok) onDone();
  };
  return (
    <div className="system-panel p-4 space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1"><Label>Name</Label><Input value={s.name} onChange={e => set('name', e.target.value)} /></div>
        <div className="space-y-1"><Label>Description</Label><Input value={s.description} onChange={e => set('description', e.target.value)} /></div>
      </div>
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <Label>What it gives (YAML)</Label>
          <Button size="xs" variant="ghost" onClick={() => setHelp(h => !h)}>{help ? 'Hide' : 'Show'} cheat sheet</Button>
        </div>
        <div className={help ? 'grid gap-2 lg:grid-cols-2' : ''}>
          <YamlBox value={s.yaml} onChange={v => set('yaml', v)} />
          {help && <pre className="overflow-x-auto rounded-md bg-muted/50 p-2 text-xs leading-relaxed">{TITLE_HELP}</pre>}
        </div>
        {check.ok ? (
          <p className="text-xs text-emerald-400">Looks good.</p>
        ) : (
          <ul className="list-disc pl-5 text-xs text-red-400">{check.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        )}
      </div>
      <div className="flex gap-2">
        <Button onClick={save} disabled={!s.name.trim() || !check.ok}>{title ? 'Save title' : 'Create title'}</Button>
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function TitlesTab() {
  const g = useGame();
  const [editing, setEditing] = useState<bigint | 'new' | null>(null);
  if (editing !== null) {
    return <TitleEditor key={String(editing)} title={editing === 'new' ? undefined : g.titles.find(t => t.id === editing)} onDone={() => setEditing(null)} />;
  }
  return (
    <div className="space-y-1">
      <Button size="sm" onClick={() => setEditing('new')}><Plus /> New title</Button>
      {g.titles.map(t => {
        const r = parseTitleYaml(t.yaml);
        const bits = r.ok
          ? [
              r.spec.levels ? `+${r.spec.levels} levels` : '',
              ...r.spec.skills.map(k => `${k.name} ${k.level}`),
              r.spec.grants.length ? `grants ${r.spec.grants.length}` : '',
              r.spec.revokes.length ? `revokes ${r.spec.revokes.length}` : '',
            ].filter(Boolean)
          : [];
        return (
          <div key={String(t.id)} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted/50">
            <button className="flex-1 text-left" onClick={() => setEditing(t.id)}>
              <span className="font-medium">{t.name}</span>{' '}
              <span className="text-muted-foreground">{bits.join(' · ') || 'prestige only'}</span>
            </button>
            <Button size="icon-sm" variant="ghost" onClick={() => confirm(`Delete ${t.name}? Every creature holding it loses it.`) && g.call(conn => conn.reducers.deleteTitle({ id: t.id }))}>
              <Trash2 />
            </Button>
          </div>
        );
      })}
    </div>
  );
}

function PlayersTab() {
  const g = useGame();
  return (
    <div className="space-y-1">
      <p className="text-sm text-muted-foreground">Players join by opening the table link and picking a name.</p>
      {g.players.map(p => (
        <div key={p.identity.toHexString()} className="flex items-center gap-3 rounded px-2 py-1 text-sm">
          <span className={`size-2 rounded-full ${p.online ? 'bg-emerald-400' : 'bg-muted'}`} />
          <span className="flex-1">{p.name}{sameId(p.identity, g.identity) && ' (you)'}</span>
          <label className="flex items-center gap-2">
            <Checkbox checked={p.isSm} onCheckedChange={v => g.call(conn => conn.reducers.setSm({ identity: p.identity, isSm: !!v }))} />
            System Master
          </label>
          {!sameId(p.identity, g.identity) && (
            <Button size="sm" variant="ghost" onClick={() => confirm(`Remove ${p.name}?`) && g.call(conn => conn.reducers.removePlayer({ identity: p.identity }))}>
              Remove
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

function SettingRow({ k, value, label }: { k: string; value: number; label: string }) {
  const g = useGame();
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="flex-1">{label}<span className="ml-2 text-xs text-muted-foreground">{k}</span></span>
      <Input className="w-32" type="number" step="any" value={v} onChange={e => setV(e.target.value)}
        onBlur={() => Number(v) !== value && g.call(conn => conn.reducers.setSetting({ key: k, value: Number(v) }))} />
    </div>
  );
}

function SettingsTab() {
  const g = useGame();
  return (
    <div className="space-y-2">
      {[...g.settings.values()].sort((a, b) => a.key.localeCompare(b.key)).map(s => (
        <SettingRow key={s.key} k={s.key} value={s.value} label={s.label} />
      ))}
    </div>
  );
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function ScenesTab() {
  const g = useGame();
  const [selected, setSelected] = useState<bigint | null>(null);
  const [name, setName] = useState('');
  const scene = g.scenes.find(s => s.id === selected);
  const create = async () => {
    const ok = await g.call(async conn => {
      await conn.reducers.createScene({ name, imageUrl: '' });
      return true;
    });
    if (ok) setName('');
  };
  return (
    <div className="grid items-start gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="space-y-2">
        <div className="flex gap-2">
          <Input value={name} onChange={e => setName(e.target.value)} placeholder="New scene name" onKeyDown={e => e.key === 'Enter' && name.trim() && create()} />
          <Button size="icon" title="Add scene" disabled={!name.trim()} onClick={create}><Plus /></Button>
        </div>
        {g.scenes.length === 0 && <p className="text-sm text-muted-foreground">No scenes yet.</p>}
        {g.scenes.map(s => {
          const count = g.playerScenes.filter(p => p.sceneId === s.id).length;
          return (
            <button
              key={String(s.id)}
              className={`flex w-full items-center gap-2 rounded-md border p-1.5 text-left text-sm hover:bg-accent ${s.id === selected ? 'border-primary bg-accent' : ''}`}
              onClick={() => setSelected(s.id === selected ? null : s.id)}
            >
              <div className="h-9 w-16 shrink-0 overflow-hidden rounded bg-black/40">
                {s.imageUrl && <img src={s.imageUrl} alt="" className="size-full object-cover" />}
              </div>
              <span className="flex-1 truncate">{s.name}</span>
              <span className="text-xs text-muted-foreground">{count} {count === 1 ? 'person' : 'people'}</span>
            </button>
          );
        })}
      </div>
      {scene && <SceneEditor key={String(scene.id)} scene={scene} onDeleted={() => setSelected(null)} />}
    </div>
  );
}

function SceneEditor({ scene, onDeleted }: { scene: Scene; onDeleted: () => void }) {
  const g = useGame();
  const initial = {
    name: scene.name,
    imageUrl: scene.imageUrl,
    cellW: String(round2(scene.cellW)),
    cellH: String(round2(scene.cellH)),
    offsetX: String(round2(scene.offsetX)),
    offsetY: String(round2(scene.offsetY)),
    metresPerSquare: String(scene.metresPerSquare),
  };
  const [f, setF] = useState(initial);
  // Follow saves from elsewhere (the grid wizard).
  useEffect(() => setF(initial), [scene]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const dirty = (Object.keys(f) as Array<keyof typeof f>).some(k => f[k] !== initial[k]);
  const [wizard, setWizard] = useState(false);
  const save = (grid?: Grid) =>
    g.call(async conn => {
      await conn.reducers.updateScene({
        sceneId: scene.id,
        name: f.name,
        imageUrl: f.imageUrl,
        cellW: grid?.cellW ?? Number(f.cellW),
        cellH: grid?.cellH ?? Number(f.cellH),
        offsetX: grid?.offsetX ?? Number(f.offsetX),
        offsetY: grid?.offsetY ?? Number(f.offsetY),
        metresPerSquare: Number(f.metresPerSquare),
      });
      return true;
    });
  const num = (label: string, k: keyof typeof f) => (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Input type="number" step="any" value={f[k]} onChange={set(k)} />
    </div>
  );
  const inScene = (identity: Identity) => g.playerScenes.some(p => sameId(p.identity, identity) && p.sceneId === scene.id);
  return (
    <div className="system-panel space-y-3 p-4">
      <div className="space-y-1">
        <Label>Name</Label>
        <Input value={f.name} onChange={set('name')} />
      </div>
      <div className="space-y-1">
        <Label>Map image URL (JPEG, PNG or GIF)</Label>
        <Input value={f.imageUrl} onChange={set('imageUrl')} placeholder="https://…/dungeon.png" />
      </div>
      {f.imageUrl && wizard ? (
        <SceneGridEditor
          imageUrl={f.imageUrl}
          grid={{ cellW: Number(f.cellW) || 50, cellH: Number(f.cellH) || 50, offsetX: Number(f.offsetX) || 0, offsetY: Number(f.offsetY) || 0 }}
          onSave={async grid => (await save(grid)) && setWizard(false)}
          onCancel={() => setWizard(false)}
        />
      ) : (
        f.imageUrl && (
          <img
            key={f.imageUrl}
            src={f.imageUrl}
            alt="This image didn't load. Check the URL."
            className="max-h-48 rounded-lg border object-contain"
          />
        )
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {num('Square width (px)', 'cellW')}
        {num('Square height (px)', 'cellH')}
        {num('Grid offset X (px)', 'offsetX')}
        {num('Grid offset Y (px)', 'offsetY')}
      </div>
      <div className="flex items-end gap-3">
        <div className="max-w-48">{num('Metres per square', 'metresPerSquare')}</div>
        {!wizard && (
          <Button variant="secondary" disabled={!f.imageUrl} title={f.imageUrl ? 'Line the grid up with the map' : 'Add a map image first'} onClick={() => setWizard(true)}>
            <Grid3x3 /> Grid wizard
          </Button>
        )}
      </div>
      <div className="flex items-center gap-3">
        <Button onClick={() => save()} disabled={!dirty}>Save scene</Button>
        {dirty && <span className="text-xs text-amber-300">Unsaved changes</span>}
        <Button
          variant="ghost"
          className="ml-auto text-red-300"
          onClick={async () => {
            if (!confirm(`Delete ${scene.name}? Its tokens go with it.`)) return;
            const ok = await g.call(async conn => {
              await conn.reducers.deleteScene({ sceneId: scene.id });
              return true;
            });
            if (ok) onDeleted();
          }}
        >
          <Trash2 /> Delete
        </Button>
      </div>
      <div className="space-y-1">
        <Label>Players in this scene</Label>
        {g.players.map(p => (
          <label key={p.identity.toHexString()} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={inScene(p.identity)}
              onCheckedChange={v => g.call(conn => conn.reducers.sendToScene({ identity: p.identity, sceneId: v ? scene.id : 0n }))}
            />
            {p.name}
            {p.isSm && <span className="text-xs text-muted-foreground">SM</span>}
          </label>
        ))}
      </div>
    </div>
  );
}

function LoreEditor({ article, onDone }: { article?: Article; onDone: () => void }) {
  const g = useGame();
  const [title, setTitle] = useState(article?.title ?? '');
  const [body, setBody] = useState(article?.body ?? '');
  const save = async () => {
    const ok = await g.call(conn => conn.reducers.saveLore({ id: article?.id ?? '', title, body }).then(() => true));
    if (ok) onDone();
  };
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label>Title</Label>
        <Input value={title} onChange={e => setTitle(e.target.value)} />
      </div>
      <div className="space-y-1">
        <Label>Article (Markdown)</Label>
        <Textarea rows={14} value={body} onChange={e => setBody(e.target.value)} />
      </div>
      <p className="text-xs text-muted-foreground">
        Readers need <code>knowledge.{article?.id ?? `lore.${slug(title || 'title')}`}</code> from one of their skills.
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={!title.trim()}>Save</Button>
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function KnowledgeTab() {
  const g = useGame();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  if (editing !== null) {
    return <LoreEditor key={editing} article={g.articles.find(a => a.id === editing)} onDone={() => setEditing(null)} />;
  }
  const sorted = [...g.articles].sort((a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
  return (
    <div className="space-y-1">
      <Button size="sm" onClick={() => setEditing('new')}><Plus /> New lore article</Button>
      {sorted.map(a => (
        <div key={a.id} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted/50">
          {a.kind === 'lore' ? (
            <button className="flex-1 text-left" onClick={() => setEditing(a.id)}>
              <span className="font-medium">{a.title}</span> <code className="text-muted-foreground">knowledge.{a.id}</code>
            </button>
          ) : (
            <span className="flex-1">
              <span className="font-medium">{a.title}</span> <code className="text-muted-foreground">knowledge.{a.id}</code>
            </span>
          )}
          {a.kind === 'lore' && (
            <Button size="icon-sm" variant="ghost" onClick={() => confirm(`Delete ${a.title}?`) && g.call(conn => conn.reducers.deleteLore({ id: a.id }))}>
              <Trash2 />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export function AdminPage() {
  return (
    <div className="system-panel p-4">
      <Tabs defaultValue="stats">
        <TabsList>
          <TabsTrigger value="stats">Stats</TabsTrigger>
          <TabsTrigger value="skills">Skills</TabsTrigger>
          <TabsTrigger value="titles">Titles</TabsTrigger>
          <TabsTrigger value="players">Players</TabsTrigger>
          <TabsTrigger value="knowledge">Knowledge</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
          <TabsTrigger value="map">Scenes</TabsTrigger>
        </TabsList>
        <TabsContent value="stats" className="pt-3"><StatsTab /></TabsContent>
        <TabsContent value="skills" className="pt-3"><SkillsTab /></TabsContent>
        <TabsContent value="titles" className="pt-3"><TitlesTab /></TabsContent>
        <TabsContent value="players" className="pt-3"><PlayersTab /></TabsContent>
        <TabsContent value="knowledge" className="pt-3"><KnowledgeTab /></TabsContent>
        <TabsContent value="settings" className="pt-3"><SettingsTab /></TabsContent>
        <TabsContent value="map" className="pt-3"><ScenesTab /></TabsContent>
      </Tabs>
    </div>
  );
}
