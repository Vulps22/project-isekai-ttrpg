import { useRef, useState, type PointerEvent } from 'react';
import { useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';

/**
 * The battle map: an image from a URL (JPEG, PNG or GIF), a grid, and tokens.
 * Positions are stored in map pixels. Drag a token you control to move it.
 */
export function MapBoard({ selected, onSelect }: { selected?: bigint; onSelect: (id: bigint) => void }) {
  const g = useGame();
  const boardRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: bigint; x: number; y: number } | null>(null);
  const [imgError, setImgError] = useState(false);
  const grid = g.map?.gridSize ?? 50;
  const url = g.map?.imageUrl ?? '';
  const tokens = g.creatures.filter(c => c.onMap);

  const toBoard = (e: PointerEvent) => {
    const rect = boardRef.current!.getBoundingClientRect();
    return {
      x: e.clientX - rect.left + boardRef.current!.scrollLeft,
      y: e.clientY - rect.top + boardRef.current!.scrollTop,
    };
  };

  const onUp = (e: PointerEvent) => {
    if (!drag) return;
    const p = toBoard(e);
    // Snap to the centre of a grid square.
    const x = Math.floor(p.x / grid) * grid + grid / 2;
    const y = Math.floor(p.y / grid) * grid + grid / 2;
    const id = drag.id;
    setDrag(null);
    void g.call(conn => conn.reducers.placeToken({ creatureId: id, x, y }));
  };

  return (
    <div
      ref={boardRef}
      className="system-panel relative h-[70vh] min-h-96 overflow-auto"
      onPointerMove={e => drag && setDrag({ ...drag, ...toBoard(e) })}
      onPointerUp={onUp}
      onPointerLeave={() => setDrag(null)}
    >
      <div className="relative min-h-full min-w-full" style={{ width: 'max-content' }}>
        {url && !imgError ? (
          <img src={url} alt="Map" className="block max-w-none select-none" draggable={false} onError={() => setImgError(true)} onLoad={() => setImgError(false)} />
        ) : (
          <div className="grid h-[70vh] w-[1200px] place-items-center text-sm text-muted-foreground">
            {url ? "The map image didn't load. Check the URL on the admin page." : 'No map yet. The SM can set one on the admin page.'}
          </div>
        )}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(to right, oklch(0.8 0.13 210 / 12%) 1px, transparent 1px), linear-gradient(to bottom, oklch(0.8 0.13 210 / 12%) 1px, transparent 1px)',
            backgroundSize: `${grid}px ${grid}px`,
          }}
        />
        {tokens.map(c => {
          const pos = drag?.id === c.id ? drag : { x: c.mapX, y: c.mapY };
          const size = grid * 0.85;
          const canMove = g.controls(c);
          return (
            <button
              key={String(c.id)}
              title={c.name}
              className={cn(
                'absolute grid place-items-center overflow-hidden rounded-full border-2 bg-secondary text-sm font-bold shadow-lg transition-[box-shadow]',
                c.owner ? 'border-primary' : 'border-red-400',
                selected === c.id && 'ring-4 ring-primary/60',
                !c.alive && 'grayscale opacity-60',
                canMove ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
              )}
              style={{ left: pos.x - size / 2, top: pos.y - size / 2, width: size, height: size }}
              onPointerDown={e => {
                onSelect(c.id);
                if (!canMove) return;
                e.preventDefault();
                setDrag({ id: c.id, ...toBoard(e) });
              }}
            >
              {c.tokenUrl ? (
                <img src={c.tokenUrl} alt="" className="size-full object-cover" draggable={false} />
              ) : (
                c.name.slice(0, 2)
              )}
              {g.controls(c) && c.maxHp > 0 && (
                <span className="absolute bottom-0 left-0 h-1 bg-red-500" style={{ width: `${Math.max(0, (c.hp / c.maxHp) * 100)}%` }} />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
