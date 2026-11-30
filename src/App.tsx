import { useState } from 'react';
import { Crown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useGame } from '@/game/GameContext';
import { AdminPage } from '@/components/AdminPage';
import { AppraisalView } from '@/components/AppraisalView';
import { EncounterTracker } from '@/components/EncounterTracker';
import { ActionBar } from '@/components/ActionBar';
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

function TablePage() {
  const g = useGame();
  const mine = g.creatures.filter(c => c.owner && c.owner.toHexString() === g.identity?.toHexString());
  const [selected, setSelected] = useState<bigint>();
  const [actorSel, setActorSel] = useState<bigint>();
  const [targetSel, setTargetSel] = useState<bigint>();
  const focus = selected !== undefined && g.creatureById.has(selected) ? selected : mine[0]?.id;
  const focused = focus !== undefined ? g.creatureById.get(focus) : undefined;

  // Whose turn is it? If it's a creature I control, I'm acting as it.
  const enc = g.encounters.find(e => e.active);
  const order = enc ? g.participants.filter(p => p.encounterId === enc.id).sort((a, b) => a.order - b.order) : [];
  const turnId = enc && order.length ? order[enc.turnIndex % order.length].creatureId : undefined;
  const turnCreature = turnId !== undefined ? g.creatureById.get(turnId) : undefined;
  const onTurn = g.controls(turnCreature) ? turnCreature : undefined;
  const chosenActor = actorSel !== undefined ? g.creatureById.get(actorSel) : undefined;
  const actor = onTurn ?? (g.controls(chosenActor) ? chosenActor : undefined) ?? mine[0];

  /** A click picks who you look at; it also picks who acts, or who gets targeted. */
  const select = (id: bigint) => {
    setSelected(id);
    const c = g.creatureById.get(id);
    if (onTurn || !g.controls(c)) {
      if (id !== actor?.id) setTargetSel(id);
    } else {
      setActorSel(id);
    }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0 space-y-4">
        {actor && <ActionBar actorId={actor.id} targetId={targetSel} onTarget={setTargetSel} />}
        <MapBoard selected={focus} target={targetSel !== actor?.id ? targetSel : undefined} onSelect={select} />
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
              <Button key={String(c.id)} size="sm" variant={c.id === focus ? 'default' : 'outline'} onClick={() => select(c.id)}>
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
