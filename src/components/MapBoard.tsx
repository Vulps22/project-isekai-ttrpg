import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Grid3x3, Maximize, Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';
import { gridFromBox, snapToCell, type Grid } from '@/game/rules';
import { ScenesStrip } from '@/components/ScenesStrip';
import { GridWizard, type Box } from '@/components/GridWizard';

/** Size used for the board when there's no map image yet. */
const BLANK = { w: 1200, h: 800 };
const MIN_SCALE = 0.1;
const MAX_SCALE = 8;

interface View {
  scale: number;
  x: number;
  y: number;
}

/**
 * The scene I'm in: an image from a URL (JPEG, PNG or GIF), a grid, and tokens.
 * Token positions are stored in map pixels, so every viewer can pan and zoom
 * their own view without moving anything for anyone else.
 *
 * - Scroll to zoom (around the cursor), drag empty space to pan.
 * - Drag a token you control to move it; it snaps to the grid.
 * - The map starts scaled to fit the table; "Fit" puts it back.
 * - The SM gets the Scenes tab along the top and the grid wizard.
 */
export function MapBoard({
  selected,
  target,
  onSelect,
  corner,
  panel,
}: {
  selected?: bigint;
  target?: bigint;
  onSelect: (id: bigint) => void;
  /** Buttons for the top-right corner. */
  corner?: ReactNode;
  /** A panel laid over the map (the Fate log). */
  panel?: ReactNode;
}) {
  const g = useGame();
  const boxRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const [size, setSize] = useState(BLANK);
  const [imgError, setImgError] = useState(false);
  const [drag, setDrag] = useState<{ id: bigint; x: number; y: number } | null>(null);
  const pan = useRef<{ startX: number; startY: number; viewX: number; viewY: number } | null>(null);
  const fitted = useRef('');
  const [wizard, setWizard] = useState<Box | null>(null);
  const scene = g.scene;
  const saved: Grid = scene ?? { cellW: 50, cellH: 50, offsetX: 0, offsetY: 0 };
  const grid: Grid = wizard ? gridFromBox(wizard.x1, wizard.y1, wizard.x2, wizard.y2) : saved;
  const url = scene?.imageUrl ?? '';
  const showImage = !!url && !imgError;
  const tokens = scene
    ? g.sceneTokens.flatMap(t => {
        const c = t.sceneId === scene.id ? g.creatureById.get(t.creatureId) : undefined;
        return c ? [{ c, x: t.x, y: t.y }] : [];
      })
    : [];

  // A different scene closes the wizard.
  useEffect(() => setWizard(null), [scene?.id]);

  /** Opens the wizard with its 3×3 box on the grid square nearest the middle of the view. */
  const openWizard = () => {
    const box = boxRef.current;
    if (!box) return;
    const mid = toMap(box.getBoundingClientRect().left + box.clientWidth / 2, box.getBoundingClientRect().top + box.clientHeight / 2);
    const c = snapToCell(saved, mid.x, mid.y);
    const x1 = c.x - saved.cellW * 1.5;
    const y1 = c.y - saved.cellH * 1.5;
    setWizard({ x1, y1, x2: x1 + saved.cellW * 3, y2: y1 + saved.cellH * 3 });
  };

  const saveWizard = async () => {
    if (!scene || !wizard) return;
    const next = gridFromBox(wizard.x1, wizard.y1, wizard.x2, wizard.y2);
    const ok = await g.call(async conn => {
      await conn.reducers.updateScene({ ...scene, sceneId: scene.id, ...next });
      return true;
    });
    if (ok) setWizard(null);
  };

  /** Scale the map so the whole thing fills the table, centred. */
  const fit = useCallback((w = size.w, h = size.h) => {
    const box = boxRef.current;
    if (!box) return;
    const scale = Math.min(box.clientWidth / w, box.clientHeight / h);
    setView({ scale, x: (box.clientWidth - w * scale) / 2, y: (box.clientHeight - h * scale) / 2 });
  }, [size]);

  // Re-fit when the map changes (not on every resize, so a player's zoom sticks).
  useEffect(() => {
    if (!showImage) setSize(BLANK);
    setImgError(false);
  }, [url]);
  useEffect(() => {
    const key = `${url}|${size.w}x${size.h}`;
    if (fitted.current === key) return;
    fitted.current = key;
    fit(size.w, size.h);
  }, [url, size, fit]);

  /** Screen point → map pixels. */
  const toMap = (clientX: number, clientY: number) => {
    const rect = boxRef.current!.getBoundingClientRect();
    return { x: (clientX - rect.left - view.x) / view.scale, y: (clientY - rect.top - view.y) / view.scale };
  };

  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const box = boxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const cx = clientX !== undefined ? clientX - rect.left : box.clientWidth / 2;
    const cy = clientY !== undefined ? clientY - rect.top : box.clientHeight / 2;
    setView(v => {
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
      const k = scale / v.scale;
      return { scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
    });
  };

  // Wheel zoom needs a non-passive listener so the page doesn't scroll too.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      // Panels over the map scroll normally.
      if ((e.target as Element).closest('[data-map-ui]')) return;
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  });

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pan.current = { startX: e.clientX, startY: e.clientY, viewX: view.x, viewY: view.y };
  };

  const onPointerMove = (e: PointerEvent) => {
    if (drag) {
      setDrag({ ...drag, ...toMap(e.clientX, e.clientY) });
    } else if (pan.current) {
      const p = pan.current;
      setView(v => ({ ...v, x: p.viewX + e.clientX - p.startX, y: p.viewY + e.clientY - p.startY }));
    }
  };

  const onPointerUp = () => {
    pan.current = null;
    if (!drag || !scene) return;
    const { x, y } = snapToCell(grid, drag.x, drag.y);
    const id = drag.id;
    setDrag(null);
    void g.call(conn => conn.reducers.placeToken({ sceneId: scene.id, creatureId: id, x, y }));
  };

  // Without Sight (table.map) there's nothing to see, though the corner buttons still work.
  const strip = g.can('admin.map.scenes') && <ScenesStrip />;
  if (!g.can('table.map')) {
    return (
      <div>
      {strip}
      <div className="system-panel relative grid h-[70vh] min-h-96 place-items-center bg-black/60">
        <p className="text-sm uppercase tracking-[0.3em] text-muted-foreground">[ You see nothing ]</p>
        <div className="absolute right-3 top-3 flex flex-col items-end gap-2">{corner}</div>
        {panel}
      </div>
      </div>
    );
  }

  return (
    <div>
    {strip}
    <div
      ref={boxRef}
      className={cn(
        'system-panel relative h-[70vh] min-h-96 touch-none select-none overflow-hidden',
        pan.current ? 'cursor-grabbing' : 'cursor-grab'
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => fit()}
    >
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{ width: size.w, height: size.h, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
      >
        {showImage ? (
          <img
            src={url}
            alt="Map"
            className="block max-w-none"
            draggable={false}
            onError={() => setImgError(true)}
            onLoad={e => setSize({ w: e.currentTarget.naturalWidth || BLANK.w, h: e.currentTarget.naturalHeight || BLANK.h })}
          />
        ) : (
          <div className="grid size-full place-items-center rounded-lg border border-dashed text-lg text-muted-foreground">
            {!scene
              ? g.isSm
                ? 'Pick a scene from the Scenes tab above.'
                : "You're not in a scene yet."
              : url
                ? "The map image didn't load. Check the URL on the admin page."
                : 'No map image yet. The SM can set one on the admin page.'}
          </div>
        )}
        {wizard ? (
          <GridWizard box={wizard} grid={grid} scale={view.scale} toMap={toMap} onChange={setWizard} />
        ) : (
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage:
                'linear-gradient(to right, oklch(0.8 0.13 210 / 12%) 1px, transparent 1px), linear-gradient(to bottom, oklch(0.8 0.13 210 / 12%) 1px, transparent 1px)',
              backgroundSize: `${grid.cellW}px ${grid.cellH}px`,
              backgroundPosition: `${grid.offsetX}px ${grid.offsetY}px`,
            }}
          />
        )}
        {tokens.map(({ c, x, y }) => {
          const pos = drag?.id === c.id ? drag : { x, y };
          const tokenSize = Math.min(grid.cellW, grid.cellH) * 0.85;
          const canMove = g.controls(c);
          return (
            <button
              key={String(c.id)}
              title={c.name}
              className={cn(
                'absolute grid place-items-center overflow-hidden rounded-full border-2 bg-secondary font-bold shadow-lg',
                c.owner ? 'border-primary' : 'border-red-400',
                selected === c.id && 'ring-4 ring-primary/60',
                target === c.id && 'outline-dashed outline-3 outline-offset-4 outline-red-400',
                !c.alive && 'grayscale opacity-60',
                canMove ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
                wizard && 'pointer-events-none opacity-50'
              )}
              style={{
                left: pos.x - tokenSize / 2,
                top: pos.y - tokenSize / 2,
                width: tokenSize,
                height: tokenSize,
                fontSize: tokenSize * 0.32,
              }}
              onPointerDown={e => {
                e.stopPropagation();
                onSelect(c.id);
                if (!canMove) return;
                e.preventDefault();
                boxRef.current?.setPointerCapture(e.pointerId);
                setDrag({ id: c.id, ...toMap(e.clientX, e.clientY) });
              }}
              onDoubleClick={e => e.stopPropagation()}
            >
              {c.tokenUrl ? <img src={c.tokenUrl} alt="" className="size-full object-cover" draggable={false} /> : c.name.slice(0, 2)}
              {g.controls(c) && c.maxHp > 0 && (
                <span className="absolute bottom-0 left-0 h-1 bg-red-500" style={{ width: `${Math.max(0, (c.hp / c.maxHp) * 100)}%` }} />
              )}
            </button>
          );
        })}
      </div>

      {(corner || (scene && g.can('admin.map.edit'))) && (
        <div data-map-ui className="absolute right-3 top-3 z-20 flex flex-col items-end gap-1" onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
          {scene && g.can('admin.map.edit') && !wizard && (
            <Button size="sm" variant="secondary" title="Line the grid up with the map" onClick={openWizard}>
              <Grid3x3 /> Grid
            </Button>
          )}
          {corner}
        </div>
      )}
      {wizard && (
        <div
          data-map-ui
          className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-lg bg-background/85 p-1.5 pl-3 text-xs backdrop-blur"
          onPointerDown={e => e.stopPropagation()}
          onDoubleClick={e => e.stopPropagation()}
        >
          <span className="text-muted-foreground">Drag the corners so the box covers 3 × 3 squares</span>
          <Button size="sm" onClick={saveWizard}>Save grid</Button>
          <Button size="sm" variant="ghost" onClick={() => setWizard(null)}>Cancel</Button>
        </div>
      )}
      {panel && (
        <div
          data-map-ui
          className="absolute bottom-16 right-3 top-24 z-10 flex w-[min(34rem,calc(100%-1.5rem))] cursor-auto flex-col justify-start"
          onPointerDown={e => e.stopPropagation()}
          onDoubleClick={e => e.stopPropagation()}
        >
          {panel}
        </div>
      )}

      <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded-lg bg-background/80 p-1 backdrop-blur" onPointerDown={e => e.stopPropagation()}>
        <Button size="icon-sm" variant="ghost" title="Zoom out" onClick={() => zoomAt(1 / 1.25)}><Minus /></Button>
        <span className="w-12 text-center text-xs tabular-nums">{Math.round(view.scale * 100)}%</span>
        <Button size="icon-sm" variant="ghost" title="Zoom in" onClick={() => zoomAt(1.25)}><Plus /></Button>
        <Button size="icon-sm" variant="ghost" title="Fit the map to the table" onClick={() => fit()}><Maximize /></Button>
      </div>
    </div>
    </div>
  );
}
