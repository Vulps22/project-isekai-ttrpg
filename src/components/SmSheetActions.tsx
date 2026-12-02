import { useState } from 'react';
import { Crown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useGame } from '@/game/GameContext';

export const EVENT_KINDS: Record<string, { label: string; def?: 'stat' | 'skill'; amount?: string; text?: string }> = {
  award_skill_xp: { label: 'Award skill XP', def: 'skill', amount: 'XP' },
  award_stat_xp: { label: 'Award stat XP', def: 'stat', amount: 'XP' },
  set_skill_level: { label: 'Set skill level', def: 'skill', amount: 'Level' },
  set_stat_level: { label: 'Set stat level', def: 'stat', amount: 'Level' },
  grant_skill: { label: 'Grant skill', def: 'skill', amount: 'At level' },
  remove_skill: { label: 'Remove skill', def: 'skill' },
  grant_title: { label: 'Grant title', text: 'Title' },
  remove_title: { label: 'Remove title', text: 'Title' },
  heal: { label: 'Heal', amount: 'HP' },
  message: { label: 'Send a message', text: 'Message' },
};

/** SM-only buttons on every status window. Changes queue until the SM pushes. */
export function SmSheetActions({ creatureId }: { creatureId: bigint }) {
  const g = useGame();
  const c = g.creatureById.get(creatureId);
  const [kind, setKind] = useState('award_skill_xp');
  const [defId, setDefId] = useState('');
  const [amount, setAmount] = useState('100');
  const [text, setText] = useState('');
  if (!c) return null;
  const meta = EVENT_KINDS[kind];
  const defs = meta.def === 'stat' ? g.stats : meta.def === 'skill' ? g.skills : [];
  const scene = g.scene;
  const onScene = !!scene && g.sceneTokens.some(t => t.sceneId === scene.id && t.creatureId === creatureId);

  const send = (applyNow: boolean) =>
    g.call(conn =>
      conn.reducers.queueEvent({
        kind,
        creatureId,
        otherId: 0n,
        defId: meta.def && defId ? BigInt(defId) : 0n,
        amount: meta.amount ? Number(amount) || 0 : 0,
        text,
        applyNow,
      })
    );

  return (
    <div className="space-y-2 rounded-lg border border-amber-400/30 bg-amber-400/5 p-3">
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-amber-300">
        <Crown className="size-3.5" /> System Master
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Select value={kind} onValueChange={k => { setKind(k); setDefId(''); }}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(EVENT_KINDS).map(([k, v]) => (
              <SelectItem key={k} value={k}>
                {v.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {meta.def ? (
          <Select value={defId} onValueChange={setDefId}>
            <SelectTrigger className="w-full">
              <SelectValue placeholder={`Pick a ${meta.def}`} />
            </SelectTrigger>
            <SelectContent>
              {defs.map(d => (
                <SelectItem key={String(d.id)} value={String(d.id)}>
                  {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : meta.text ? (
          kind === 'remove_title' && c.titles.length ? (
            <Select value={text} onValueChange={setText}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Pick a title" />
              </SelectTrigger>
              <SelectContent>
                {c.titles.map(t => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <>
              <Input placeholder={meta.text} value={text} onChange={e => setText(e.target.value)} list={kind === 'grant_title' ? 'title-defs' : undefined} />
              {kind === 'grant_title' && (
                <datalist id="title-defs">
                  {g.titles.map(t => <option key={String(t.id)} value={t.name} />)}
                </datalist>
              )}
            </>
          )
        ) : (
          <div />
        )}
        {meta.amount && (
          <Input type="number" placeholder={meta.amount} value={amount} onChange={e => setAmount(e.target.value)} />
        )}
        {meta.amount && meta.def && <Input placeholder="Reason (optional)" value={text} onChange={e => setText(e.target.value)} />}
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => send(false)} disabled={!!meta.def && !defId}>
          Queue
        </Button>
        <Button size="sm" variant="outline" onClick={() => send(true)} disabled={!!meta.def && !defId}>
          Apply now
        </Button>
      </div>

      <div className="flex flex-wrap gap-2 pt-1">
        {scene && (onScene ? (
          <Button size="sm" variant="ghost" onClick={() => g.call(conn => conn.reducers.removeToken({ sceneId: scene.id, creatureId }))}>
            Remove from {scene.name}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              // Drop it on the first free square along the top rows.
              const s = scene;
              const taken = new Set(
                g.sceneTokens
                  .filter(t => t.sceneId === s.id)
                  .map(t => `${Math.floor((t.x - s.offsetX) / s.cellW)},${Math.floor((t.y - s.offsetY) / s.cellH)}`)
              );
              let i = 0;
              while (taken.has(`${(i % 12) + 1},${Math.floor(i / 12) + 1}`)) i++;
              const x = s.offsetX + ((i % 12) + 1.5) * s.cellW;
              const y = s.offsetY + (Math.floor(i / 12) + 1.5) * s.cellH;
              void g.call(conn => conn.reducers.placeToken({ sceneId: s.id, creatureId, x, y }));
            }}
          >
            Drop on {scene.name}
          </Button>
        ))}
        {(!c.alive || c.hp <= 0) && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              g.call(conn =>
                conn.reducers.setPools({
                  creatureId,
                  hp: Math.max(1, c.hp),
                  maxHp: c.maxHp,
                  mp: c.mp,
                  maxMp: c.maxMp,
                  stamina: c.stamina,
                  maxStamina: c.maxStamina,
                  ap: c.ap,
                  alive: true,
                })
              )
            }
          >
            Revive (1 HP)
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            g.call(conn =>
              conn.reducers.setPools({
                creatureId,
                hp: c.maxHp,
                maxHp: c.maxHp,
                mp: c.maxMp,
                maxMp: c.maxMp,
                stamina: c.maxStamina,
                maxStamina: c.maxStamina,
                ap: c.ap,
                alive: true,
              })
            )
          }
        >
          Full restore
        </Button>
      </div>
    </div>
  );
}
