import type { DragEvent, ReactNode } from 'react';
import { ChevronRight, MapPin } from 'lucide-react';
import { sameId, useGame } from '@/game/GameContext';
import type { Creature } from '@/module_bindings/types';
import { CREATURE_DRAG, tokenOnScreen } from '@/game/drag';

/**
 * The SM's list of every creature, beside the map when no sheet is open:
 * player characters by player, and the rest by species. Click to open a
 * sheet; drag onto the map to drop a token there.
 */
export function CreatureRoster({ onSelect }: { onSelect: (id: bigint) => void }) {
  const g = useGame();
  const byName = (a: Creature, b: Creature) => a.name.localeCompare(b.name);
  const players = g.players
    .map(p => ({ p, cs: g.creatures.filter(c => sameId(c.owner, p.identity)).sort(byName) }))
    .filter(x => x.cs.length > 0);
  const species = new Map<string, Creature[]>();
  for (const c of g.creatures) {
    if (c.owner) continue;
    const k = c.species || 'Unknown';
    species.set(k, [...(species.get(k) ?? []), c]);
  }
  const groups = [...species.entries()].sort(([a], [b]) => a.localeCompare(b));
  const row = (c: Creature) => <RosterRow key={String(c.id)} c={c} onSelect={onSelect} />;
  return (
    <div className="system-panel space-y-2 p-3">
      <p className="text-xs text-muted-foreground">Click to open a sheet. Drag onto the map to place a token.</p>
      <Section title="Players" count={players.reduce((n, x) => n + x.cs.length, 0)}>
        {players.length === 0 && <Empty>No player characters yet.</Empty>}
        {players.map(({ p, cs }) => (
          <Section key={p.identity.toHexString()} title={p.name} count={cs.length} small>
            {cs.map(row)}
          </Section>
        ))}
      </Section>
      <Section title="Creatures" count={groups.reduce((n, [, cs]) => n + cs.length, 0)}>
        {groups.length === 0 && <Empty>No creatures yet.</Empty>}
        {groups.map(([name, cs]) => (
          <Section key={name} title={name} count={cs.length} small>
            {cs.sort(byName).map(row)}
          </Section>
        ))}
      </Section>
    </div>
  );
}

function Section({ title, count, small, children }: { title: string; count: number; small?: boolean; children: ReactNode }) {
  return (
    <details open className="group/s">
      <summary
        className={
          small
            ? 'flex cursor-pointer list-none items-center gap-1 rounded px-1 py-0.5 text-sm hover:bg-accent'
            : 'flex cursor-pointer list-none items-center gap-1 text-xs uppercase tracking-widest text-primary'
        }
      >
        <ChevronRight className="size-3.5 transition-transform group-open/s:rotate-90" />
        <span className="flex-1">{title}</span>
        <span className="text-xs text-muted-foreground">{count}</span>
      </summary>
      <div className={small ? 'ml-3 space-y-0.5 py-0.5' : 'space-y-1 pt-1'}>{children}</div>
    </details>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="px-1 text-sm text-muted-foreground">{children}</p>;

function RosterRow({ c, onSelect }: { c: Creature; onSelect: (id: bigint) => void }) {
  const g = useGame();
  const onScene = !!g.scene && g.sceneTokens.some(t => t.sceneId === g.scene!.id && t.creatureId === c.id);
  return (
    <button
      draggable
      onDragStart={(e: DragEvent) => {
        e.dataTransfer.setData(CREATURE_DRAG, String(c.id));
        // Drag the token itself, at the size it'll be on the map.
        const ghost = (e.currentTarget as HTMLElement).querySelector('[data-token]')!.cloneNode(true) as HTMLElement;
        const px = Math.round(tokenOnScreen.px);
        Object.assign(ghost.style, { position: 'fixed', top: '-1000px', left: '0', width: `${px}px`, height: `${px}px`, fontSize: `${px * 0.32}px`, borderWidth: '2px' });
        document.body.appendChild(ghost);
        e.dataTransfer.setDragImage(ghost, px / 2, px / 2);
        setTimeout(() => ghost.remove());
        e.dataTransfer.effectAllowed = 'copyMove';
      }}
      onClick={() => onSelect(c.id)}
      className="flex w-full cursor-grab items-center gap-2 rounded px-1.5 py-1 text-left text-sm hover:bg-accent active:cursor-grabbing"
    >
      <span
        data-token
        className={`grid size-7 shrink-0 place-items-center overflow-hidden rounded-full border bg-secondary text-[10px] font-bold ${c.owner ? 'border-primary' : 'border-red-400'}`}
      >
        {c.tokenUrl ? <img src={c.tokenUrl} alt="" className="size-full object-cover" draggable={false} /> : c.name.slice(0, 2)}
      </span>
      <span className={c.alive ? 'flex-1 truncate' : 'flex-1 truncate text-muted-foreground line-through'}>{c.name}</span>
      <span className="text-xs text-muted-foreground">Lv {c.level}</span>
      {onScene && <MapPin className="size-3.5 text-primary" aria-label="On this scene" />}
    </button>
  );
}
