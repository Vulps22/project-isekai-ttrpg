import { useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';

/**
 * Links opened by a skill's `message` step (Telepathy). Each link joins two
 * creatures; either end can talk until it fades.
 */
export function Messages() {
  const g = useGame();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const channels = [...g.channels].sort((a, b) => Number(b.id - a.id));
  const [openId, setOpenId] = useState<bigint>();
  const open = channels.find(c => c.id === openId) ?? channels[0];

  if (channels.length === 0) {
    return <p className="system-panel p-4 text-sm text-muted-foreground">No one is linked to you. Telepathy and similar skills open a link here.</p>;
  }
  return (
    <div className="grid gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
      <div className="system-panel space-y-1 p-2">
        {channels.map(ch => {
          const live = Number(ch.expiresAtMicros / 1000n) > now;
          return (
            <button
              key={String(ch.id)}
              onClick={() => setOpenId(ch.id)}
              className={cn('w-full rounded px-2 py-1 text-left text-sm hover:bg-muted/50', open?.id === ch.id && 'bg-muted')}
            >
              <div className="font-medium">
                {g.creatureById.get(ch.aId)?.name ?? '?'} ↔ {g.creatureById.get(ch.bId)?.name ?? '?'}
              </div>
              <div className="text-xs text-muted-foreground">
                {ch.via} · {live ? `${Math.max(1, Math.round((Number(ch.expiresAtMicros / 1000n) - now) / 60000))} min left` : 'faded'}
              </div>
            </button>
          );
        })}
      </div>
      {open && <Conversation channelId={open.id} now={now} />}
    </div>
  );
}

function Conversation({ channelId, now }: { channelId: bigint; now: number }) {
  const g = useGame();
  const ch = g.channels.find(c => c.id === channelId)!;
  const ends = [ch.aId, ch.bId].map(id => g.creatureById.get(id)).filter(c => !!c);
  const mineEnds = ends.filter(c => g.controls(c));
  const [fromId, setFromId] = useState<bigint | undefined>(mineEnds[0]?.id);
  const [text, setText] = useState('');
  const live = Number(ch.expiresAtMicros / 1000n) > now;
  const msgs = g.messages.filter(m => m.channelId === channelId).sort((a, b) => Number(a.id - b.id));
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [msgs.length]);
  const from = fromId ?? mineEnds[0]?.id;

  const send = async () => {
    if (!from || !text.trim()) return;
    const ok = await g.call(conn => conn.reducers.sendMessage({ channelId, fromId: from, text }).then(() => true));
    if (ok) setText('');
  };

  return (
    <div className="system-panel flex max-h-[70vh] flex-col p-3">
      <div className="flex-1 space-y-2 overflow-y-auto pb-2">
        {msgs.length === 0 && <p className="text-sm text-muted-foreground">Nothing said yet.</p>}
        {msgs.map(m => {
          const who = g.creatureById.get(m.fromId);
          const mine = g.controls(who);
          return (
            <div key={String(m.id)} className={cn('max-w-[80%] rounded-lg px-3 py-1.5 text-sm', mine ? 'ml-auto bg-primary/20' : 'bg-muted')}>
              <div className="text-xs font-semibold text-muted-foreground">{who?.name ?? '?'}</div>
              {m.text}
            </div>
          );
        })}
        <div ref={end} />
      </div>
      {live && mineEnds.length > 0 ? (
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void send(); }}>
          {mineEnds.length > 1 && (
            <select className="rounded border border-input bg-transparent px-2 text-sm" value={String(from)} onChange={e => setFromId(BigInt(e.target.value))}>
              {mineEnds.map(c => <option key={String(c.id)} value={String(c.id)}>{c.name}</option>)}
            </select>
          )}
          <Input value={text} onChange={e => setText(e.target.value)} placeholder="Think it at them…" maxLength={2000} />
          <Button type="submit" disabled={!text.trim()}><Send /></Button>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">{live ? 'You can only read this link.' : 'The link has faded.'}</p>
      )}
    </div>
  );
}
