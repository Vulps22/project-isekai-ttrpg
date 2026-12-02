import { useEffect, useRef, useState } from 'react';
import { Crown, Send, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';
import { AdminPage } from '@/components/AdminPage';
import { FateClips } from '@/components/FateClip';
import { DetailPanel, type Detail } from '@/components/DetailPanel';
import { EncounterButton, EncounterTracker } from '@/components/EncounterTracker';
import { KnowledgePage } from '@/components/KnowledgePage';
import { MapBoard } from '@/components/MapBoard';
import { CreatureRoster } from '@/components/CreatureRoster';
import { Messages } from '@/components/Messages';
import { NoteButton } from '@/components/Notes';
import { Requests } from '@/components/Requests';
import { RollLog, RollLogButton } from '@/components/RollLog';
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
  const [actorSel, setActorSel] = useState<bigint>();
  const [targetSel, setTargetSel] = useState<bigint>();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [panel, setPanel] = useState<'log' | 'encounter' | null>(null);
  const toggle = (which: 'log' | 'encounter') => setPanel(p => (p === which ? null : which));

  // Whose turn is it? If it's a creature I control, its sheet is the one up.
  const enc = g.encounters.find(e => e.active);
  const order = enc ? g.participants.filter(p => p.encounterId === enc.id).sort((a, b) => a.order - b.order) : [];
  const turnId = enc && order.length ? order[enc.turnIndex % order.length].creatureId : undefined;
  const turnCreature = turnId !== undefined ? g.creatureById.get(turnId) : undefined;
  const onTurn = g.controls(turnCreature) ? turnCreature : undefined;
  const chosen = actorSel !== undefined ? g.creatureById.get(actorSel) : undefined;
  // Players are held on their creature's sheet for its turn; the SM looks wherever they like.
  const actor = (g.isSm ? undefined : onTurn) ?? (g.controls(chosen) ? chosen : undefined) ?? mine[0];
  // Each new turn opens that creature's sheet for the SM.
  useEffect(() => {
    if (g.isSm && turnId !== undefined) setActorSel(turnId);
  }, [g.isSm, turnId, enc?.round]);
  const target = targetSel !== undefined && targetSel !== actor?.id ? g.creatureById.get(targetSel) : undefined;

  /** Targeting someone also opens what you know about them beside the map. */
  const setTarget = (id: bigint | undefined) => {
    setTargetSel(id);
    if (id !== undefined) setDetail({ kind: 'creature', id });
  };

  // A fresh Appraisal or Insight result opens straight away, for the SM too.
  const latest = g.appraisals.reduce<bigint>((m, a) => (a.id > m ? a.id : m), 0n);
  const seenAppraisal = useRef<bigint | null>(null);
  useEffect(() => {
    if (seenAppraisal.current !== null && latest > seenAppraisal.current) {
      const a = g.appraisals.find(x => x.id === latest);
      if (a) setDetail({ kind: 'creature', id: a.targetId });
    }
    seenAppraisal.current = latest;
  }, [latest, g.appraisals]);

  /** Clicking a token you control opens its sheet; clicking anyone else targets them. */
  const select = (id: bigint) => {
    const c = g.creatureById.get(id);
    const acting = g.isSm ? actor !== undefined && actor.id === turnId : !!onTurn;
    if (acting || !g.controls(c)) {
      if (id !== actor?.id) setTarget(id);
    } else {
      setActorSel(id);
    }
  };

  return (
    <>
      <div className={cn('grid h-[calc(100dvh-5.25rem)] min-h-[32rem] gap-4', detail && 'xl:grid-cols-[minmax(0,1fr)_400px]')}>
        <MapBoard
          selected={actor?.id}
          target={target?.id}
          onSelect={select}
          side={
            // My side sits over the map's left edge.
            <>
              {mine.length > 1 && (
                <div className="flex flex-wrap gap-1">
                  {mine.map(c => (
                    <Button key={String(c.id)} size="sm" variant={c.id === actor?.id ? 'default' : 'outline'} onClick={() => setActorSel(c.id)}>
                      {c.name}
                    </Button>
                  ))}
                </div>
              )}
              {actor && (
                <div className="relative">
                  <StatusWindow creatureId={actor.id} targetId={target?.id} onTarget={setTarget} onDetail={setDetail} />
                  {g.isSm && (
                    <Button size="icon-sm" variant="ghost" title="Close" className="absolute right-2 top-2" onClick={() => setActorSel(undefined)}>
                      <X />
                    </Button>
                  )}
                </div>
              )}
              {g.isSm && !actor && <CreatureRoster onSelect={select} />}
              {mine.length === 0 && !g.isSm && <NewCharacter />}
            </>
          }
          corner={
            <>
              {g.can('table.encounter') && <EncounterButton open={panel === 'encounter'} onClick={() => toggle('encounter')} />}
              {g.can('table.fate_log') && <RollLogButton open={panel === 'log'} onClick={() => toggle('log')} />}
              {(actor ? g.canSelf(actor.id, 'table.notes') : g.isSm) && <NoteButton creatureId={actor?.id} />}
            </>
          }
          panel={
            panel === 'log' ? (
              <RollLog onClose={() => setPanel(null)} />
            ) : panel === 'encounter' && g.can('table.encounter') ? (
              <EncounterTracker onClose={() => setPanel(null)} />
            ) : null
          }
        />

        {/* Not me: whatever I'm looking at that isn't my own character. */}
        {detail && (
          <aside className="min-h-0 overflow-y-auto">
            <DetailPanel detail={detail} actorId={actor?.id} onOpen={setDetail} onClose={() => setDetail(null)} />
          </aside>
        )}
      </div>
    </>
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
  // A cheat skill granting admin.* powers opens the SM's tabs too; each button still checks its own permission.
  const smPanel = ['admin.creatures', 'admin.encounter', 'admin.xp', 'admin.queue', 'admin.fate', 'admin.map'].some(p => g.can(`${p}.x`) || g.can(p));
  const admin = g.can('admin.rules');

  return (
    <Tabs defaultValue="table" className="p-4">
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <span className="text-xs uppercase tracking-[0.3em] text-primary">[ System ]</span>
        <TabsList>
          <TabsTrigger value="table">Table</TabsTrigger>
          {smPanel && <TabsTrigger value="sm">SM panel</TabsTrigger>}
          {admin && <TabsTrigger value="admin">Admin</TabsTrigger>}
          {g.can('table.knowledge') && <TabsTrigger value="knowledge">Knowledge</TabsTrigger>}
          {(g.isSm || g.channels.length > 0) && <TabsTrigger value="messages">Messages</TabsTrigger>}
        </TabsList>
        <div className="ml-auto flex items-center gap-2">
          {!hasSm && (
            <Button size="sm" variant="outline" onClick={() => g.call(conn => conn.reducers.claimSm({}))}>
              <Crown /> Become System Master
            </Button>
          )}
          {g.isSm && g.queue.length > 0 && (
            <Button size="sm" onClick={() => g.call(conn => conn.reducers.pushQueue({}))}>
              <Send /> Push {g.queue.length} queued event{g.queue.length === 1 ? '' : 's'} now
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
      <Requests />
      <FateClips />
      {g.can('table.knowledge') && (
        <TabsContent value="knowledge">
          <KnowledgePage />
        </TabsContent>
      )}
      <TabsContent value="messages">
        <Messages />
      </TabsContent>
      <TabsContent value="table">
        <TablePage />
      </TabsContent>
      {smPanel && (
        <TabsContent value="sm">
          <SmPanel />
        </TabsContent>
      )}
      {admin && (
        <TabsContent value="admin">
          <AdminPage />
        </TabsContent>
      )}
    </Tabs>
  );
}
