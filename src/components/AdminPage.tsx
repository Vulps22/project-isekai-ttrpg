import { useEffect, useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { sameId, useGame } from '@/game/GameContext';
import type { SkillDef, StatDef } from '@/module_bindings/types';

const STAT_ROLES = ['', 'vitality', 'intelligence', 'agility', 'recovery', 'resistance', 'obscurity', 'awareness'];
const SKILL_ROLES = ['', 'luck', 'reaction', 'appraisal', 'insight', 'resistance', 'immunity', 'running'];
const ROLE_HELP: Record<string, string> = {
  vitality: 'drives HP',
  intelligence: 'drives MP; mana skills feed it',
  agility: 'drives Stamina and AP',
  recovery: 'regenerates pools each round',
  resistance: 'passive armour',
  obscurity: 'hides your window',
  awareness: 'notices Insight',
  luck: 'used after failed rolls',
  reaction: 'turn order and defence',
  appraisal: 'permission-based look',
  insight: 'covert full look',
  immunity: 'can drop damage to zero',
  running: 'drains Stamina',
};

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

const blankSkill = {
  name: '', description: '', role: '', element: '', usesMana: false, usesStamina: false, dealsDamage: false, damageStatId: 0n, starter: false, item: '', noTarget: false,
};

function SkillEditor({ skill, onDone }: { skill?: SkillDef; onDone: () => void }) {
  const g = useGame();
  const [s, setS] = useState(() => (skill ? { ...skill } : { ...blankSkill, id: 0n }));
  const [links, setLinks] = useState(() =>
    new Map(g.links.filter(l => skill && l.skillId === skill.id).map(l => [l.statId, l.weight]))
  );
  const set = <K extends keyof typeof s>(k: K, v: (typeof s)[K]) => setS(p => ({ ...p, [k]: v }));

  const save = async () => {
    const input = {
      name: s.name, description: s.description, role: s.role, element: s.element, usesMana: s.usesMana,
      usesStamina: s.usesStamina, dealsDamage: s.dealsDamage, damageStatId: s.damageStatId, starter: s.starter, item: s.item, noTarget: s.noTarget,
    };
    let id = skill?.id;
    if (skill) await g.call(conn => conn.reducers.updateSkill({ id: skill.id, input }));
    else {
      await g.call(conn => conn.reducers.createSkill({ input }));
      return onDone(); // links are set once the new skill exists
    }
    if (id !== undefined) {
      await g.call(conn =>
        conn.reducers.setSkillLinks({ skillId: id!, links: [...links].map(([statId, weight]) => ({ statId, weight })) })
      );
    }
    onDone();
  };

  return (
    <div className="system-panel p-4 space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1"><Label>Name</Label><Input value={s.name} onChange={e => set('name', e.target.value)} /></div>
        <div className="space-y-1"><Label>Element (pairs with resistances)</Label><Input value={s.element} onChange={e => set('element', e.target.value)} placeholder="heat" /></div>
        <div className="space-y-1"><Label>Item (shown in the actions table)</Label><Input value={s.item} onChange={e => set('item', e.target.value)} placeholder="Sword" /></div>
        <div className="space-y-1"><Label>Description</Label><Input value={s.description} onChange={e => set('description', e.target.value)} /></div>
        <div className="space-y-1"><Label>Role</Label><RolePicker value={s.role} roles={SKILL_ROLES} onChange={v => set('role', v)} /></div>
        <div className="space-y-1">
          <Label>Damage dice stat</Label>
          <Select value={String(s.damageStatId)} onValueChange={v => set('damageStatId', BigInt(v))}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="0">First stat it feeds</SelectItem>
              {g.stats.map(st => <SelectItem key={String(st.id)} value={String(st.id)}>{st.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        {(['dealsDamage', 'usesMana', 'usesStamina', 'noTarget', 'starter'] as const).map(k => (
          <label key={k} className="flex items-center gap-2">
            <Checkbox checked={s[k]} onCheckedChange={v => set(k, !!v)} />
            {{ dealsDamage: 'Deals damage', usesMana: 'Uses mana', usesStamina: 'Uses stamina', noTarget: 'No target (used on yourself)', starter: 'Every new character starts with it' }[k]}
          </label>
        ))}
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
        <Button onClick={save} disabled={!s.name.trim()}>{skill ? 'Save skill' : 'Create skill'}</Button>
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
              {[s.role, s.element, s.dealsDamage && 'damage', s.usesMana && 'mana', s.starter && 'starter'].filter(Boolean).join(' · ')}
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

function MapTab() {
  const g = useGame();
  const [url, setUrl] = useState(g.map?.imageUrl ?? '');
  const [grid, setGrid] = useState(String(g.map?.gridSize ?? 50));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const gridSize = Math.max(10, Number(grid) || 50);
  const dirty = url.trim() !== (g.map?.imageUrl ?? '') || gridSize !== (g.map?.gridSize ?? 50);
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(t);
  }, [saved]);
  const save = async () => {
    setSaving(true);
    const ok = await g.call(async conn => {
      await conn.reducers.setMap({ imageUrl: url, gridSize });
      return true;
    });
    setSaving(false);
    if (ok) {
      setSaved(true);
      toast.success('Map saved. Everyone at the table sees it now.');
    }
  };
  return (
    <div className="max-w-xl space-y-3">
      <div className="space-y-1">
        <Label>Map image URL (JPEG, PNG or GIF)</Label>
        <Input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://…/dungeon.png" />
      </div>
      <div className="space-y-1">
        <Label>Grid square size (pixels)</Label>
        <Input type="number" min={10} value={grid} onChange={e => setGrid(e.target.value)} />
      </div>
      <div className="flex items-center gap-3">
        <Button onClick={save} disabled={saving}>
          {saved ? <><Check /> Saved</> : saving ? 'Saving…' : 'Save map'}
        </Button>
        {dirty && !saving && <span className="text-xs text-amber-300">Unsaved changes</span>}
      </div>
      {g.map?.imageUrl && (
        <div className="space-y-1">
          <Label>Current map</Label>
          <img
            key={g.map.imageUrl}
            src={g.map.imageUrl}
            alt="Current map"
            className="max-h-48 rounded-lg border object-contain"
            onError={e => (e.currentTarget.alt = "This image didn't load. Check the URL.")}
          />
        </div>
      )}
    </div>
  );
}

/** The admin page: every setting-driven feature adds a setting here. */
export function AdminPage() {
  return (
    <div className="system-panel p-4">
      <Tabs defaultValue="stats">
        <TabsList>
          <TabsTrigger value="stats">Stats</TabsTrigger>
          <TabsTrigger value="skills">Skills</TabsTrigger>
          <TabsTrigger value="players">Players</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
          <TabsTrigger value="map">Map</TabsTrigger>
        </TabsList>
        <TabsContent value="stats" className="pt-3"><StatsTab /></TabsContent>
        <TabsContent value="skills" className="pt-3"><SkillsTab /></TabsContent>
        <TabsContent value="players" className="pt-3"><PlayersTab /></TabsContent>
        <TabsContent value="settings" className="pt-3"><SettingsTab /></TabsContent>
        <TabsContent value="map" className="pt-3"><MapTab /></TabsContent>
      </Tabs>
    </div>
  );
}
