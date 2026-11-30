import { useState } from 'react';
import { Bell, Crown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useGame } from '@/game/GameContext';
import { AdminPage } from '@/components/AdminPage';
import { AppraisalView } from '@/components/AppraisalView';
import { EncounterTracker } from '@/components/EncounterTracker';
import { MapBoard } from '@/components/MapBoard';
import { Requests } from '@/components/Requests';
import { RollLog } from '@/components/RollLog';
import { SmPanel } from '@/components/SmPanel';
import { StatusWindow } from '@/components/StatusWindow';

function JoinScreen() {
  const g = useGame();
  const [name, setName] = useState('');
  return (
    <div className="grid min-h-screen place-items-center p-4">
      <form
        className="system-panel w-full max-w-sm space-y-4 p-6"
        onSubmit={e => {
          e.preventDefault();
          void g.call(conn => conn.reducers.join({ name }));
        }}
      >
        <div>
          <p className="text-xs uppercase tracking-[0.3em] text-primary">[ System ]</p>
          <h1 className="text-2xl font-bold">Welcome, traveller.</h1>
          <p className="text-sm text-muted-foreground">You have been summoned. State your name.</p>
        </div>
        <Input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Your name" />
        <Button type="submit" className="w-full" disabled={!name.trim()}>
          Join the table
        </Button>
      </form>
    </div>
  );
}

function NewCharacter() {
  const g = useGame();
  const [f, setF] = useState({ name: '', species: 'Human', age: '', className: '', tokenUrl: '' });
  const field = (k: keyof typeof f, label: string, placeholder = '') => (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Input value={f[k]} placeholder={placeholder} onChange={e => setF({ ...f, [k]: e.target.value })} />
    </div>
  );
  return (
    <div className="system-panel space-y-3 p-4">
      <h3 className="text-sm font-semibold text-primary">Create your character</h3>
      <p className="text-xs text-muted-foreground">Everyone starts at level 1. Skills and stats grow by use.</p>
      <div className="grid grid-cols-2 gap-2">
        {field('name', 'Name')}
        {field('species', 'Species')}
        {field('age', 'Age')}
        {field('className', 'Class', 'optional')}
      </div>
      {field('tokenUrl', 'Token image URL', 'https://…/portrait.png')}
      <Button disabled={!f.name.trim()} onClick={() => g.call(conn => conn.reducers.createCharacter(f))}>
        Create
      </Button>
    </div>
  );
}

function NotificationBell() {
  const g = useGame();
  const [open, setOpen] = useState(false);
  const list = [...g.notifications].sort((a, b) => Number(b.id - a.id));
  return (
    <div className="relative">
      <Button variant="ghost" size="icon" onClick={() => setOpen(o => !o)} title="Notifications">
        <Bell />
        {list.length > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid size-4 place-items-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
            {list.length > 99 ? '99' : list.length}
          </span>
        )}
      </Button>
      {open && (
        <div className="system-panel absolute right-0 z-50 mt-2 w-96 bg-popover p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Notifications</span>
            <Button size="xs" variant="ghost" onClick={() => g.call(conn => conn.reducers.clearNotifications({}))}>
              Clear
            </Button>
          </div>
          <ScrollArea className="h-80">
            {list.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
            <ul className="space-y-1 pr-2">
              {list.map(n => (
                <li key={String(n.id)} className="flex gap-2 rounded bg-muted/40 px-2 py-1 text-sm">
                  <span className="flex-1">{n.text}</span>
                  {n.requestId === 0n && (
                    <button className="text-muted-foreground hover:text-foreground" onClick={() => g.call(conn => conn.reducers.dismissNotification({ id: n.id }))}>
                      ×
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </ScrollArea>
        </div>
      )}
    </div>
  );
}

function TablePage() {
  const g = useGame();
  const mine = g.creatures.filter(c => c.owner && c.owner.toHexString() === g.identity?.toHexString());
  const [selected, setSelected] = useState<bigint>();
  const focus = selected !== undefined && g.creatureById.has(selected) ? selected : mine[0]?.id;
  const focused = focus !== undefined ? g.creatureById.get(focus) : undefined;

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0 space-y-4">
        <MapBoard selected={focus} onSelect={setSelected} />
        <div className="grid gap-4 md:grid-cols-2">
          <EncounterTracker />
          <RollLog />
        </div>
      </div>
      <div className="space-y-4">
        <Requests />
        {mine.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {mine.map(c => (
              <Button key={String(c.id)} size="sm" variant={c.id === focus ? 'default' : 'outline'} onClick={() => setSelected(c.id)}>
                {c.name}
              </Button>
            ))}
          </div>
        )}
        {focused && (g.controls(focused) ? <StatusWindow creatureId={focused.id} /> : <AppraisalView creatureId={focused.id} />)}
        {focused && !g.controls(focused) && mine[0] && (
          <Button size="sm" variant="ghost" onClick={() => setSelected(mine[0].id)}>
            Back to {mine[0].name}
          </Button>
        )}
        {mine.length === 0 && !g.isSm && <NewCharacter />}
      </div>
    </div>
  );
}

export default function App() {
  const g = useGame();
  const hasSm = g.players.some(p => p.isSm);

  if (!g.ready) {
    return (
      <div className="grid min-h-screen place-items-center text-muted-foreground">
        {g.connected ? 'Loading the System…' : 'Connecting to the System…'}
      </div>
    );
  }
  if (!g.me) return <JoinScreen />;

  return (
    <Tabs defaultValue="table" className="mx-auto max-w-[1600px] p-4">
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <span className="text-xs uppercase tracking-[0.3em] text-primary">[ System ]</span>
        <TabsList>
          <TabsTrigger value="table">Table</TabsTrigger>
          {g.isSm && <TabsTrigger value="sm">SM panel</TabsTrigger>}
          {g.isSm && <TabsTrigger value="admin">Admin</TabsTrigger>}
        </TabsList>
        <div className="ml-auto flex items-center gap-2">
          {!hasSm && (
            <Button size="sm" variant="outline" onClick={() => g.call(conn => conn.reducers.claimSm({}))}>
              <Crown /> Become System Master
            </Button>
          )}
          <span className="text-sm">{g.me.name}</span>
          {g.isSm && (
            <Badge variant="outline" className="border-amber-400/50 text-amber-300">
              SM
            </Badge>
          )}
          {!g.connected && <Badge variant="destructive">Reconnecting</Badge>}
          <NotificationBell />
        </div>
      </header>
      <TabsContent value="table">
        <TablePage />
      </TabsContent>
      {g.isSm && (
        <TabsContent value="sm">
          <SmPanel />
        </TabsContent>
      )}
      {g.isSm && (
        <TabsContent value="admin">
          <AdminPage />
        </TabsContent>
      )}
    </Tabs>
  );
}
