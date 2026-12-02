import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Check, Maximize, Minus, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { sameId, useGame } from '@/game/GameContext';
import { inEncounter, moveCost, pathMetres, toPath, toPoints, type Point } from '@/game/moves';
import { cn } from '@/lib/utils';
import { snapToCell, type Grid } from '@/game/rules';
import { ScenesStrip } from '@/components/ScenesStrip';
import { CREATURE_DRAG, tokenOnScreen } from '@/game/drag';
import { toast } from 'sonner';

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
 * - Drag a token you control to move it; it snaps to the grid. In an
 *   encounter the move is planned first: shift-drop adds a step, right-click
 *   takes the last one off, and Done pays for the whole path.
 * - The map starts scaled to fit the table; "Fit" puts it back.
 * - The SM gets the Scenes tab along the top.
 */
export function MapBoard({
  selected,
  target,
  onSelect,
  corner,
  panel,
  side,
}: {
  selected?: bigint;
  target?: bigint;
  onSelect: (id: bigint) => void;
  /** Buttons for the top-right corner. */
  corner?: ReactNode;
  /** A panel laid over the map's right side (the Fate log, the encounter). */
  panel?: ReactNode;
  /** Laid over the map's left side (my status window, the SM's roster). */
  side?: ReactNode;
}) {
  const g = useGame();
  const boxRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const [size, setSize] = useState(BLANK);
  const [imgError, setImgError] = useState(false);
  const [drag, setDrag] = useState<{ id: bigint; x: number; y: number; shift: boolean } | null>(null);
  // A planned path I've just changed, shown until the server's copy catches up.
  const [optimistic, setOptimistic] = useState<{ id: bigint; path: number[] } | null>(null);
  const [myPlanId, setMyPlanId] = useState<bigint>();
  const pan = useRef<{ startX: number; startY: number; viewX: number; viewY: number } | null>(null);
  const fitted = useRef('');
  const scene = g.scene;
  const grid: Grid = scene ?? { cellW: 50, cellH: 50, offsetX: 0, offsetY: 0 };
  const url = scene?.imageUrl ?? '';
  const showImage = !!url && !imgError;
  const tokens = scene
    ? g.sceneTokens.flatMap(t => {
        const c = t.sceneId === scene.id ? g.creatureById.get(t.creatureId) : undefined;
        return c ? [{ c, x: t.x, y: t.y }] : [];
      })
    : [];

  const serverPlan = (id: bigint) => g.movePlans.find(p => p.creatureId === id && p.sceneId === scene?.id)?.path ?? [];
  const planOf = (id: bigint): Point[] => toPoints(optimistic?.id === id ? optimistic.path : serverPlan(id));
  useEffect(() => {
    if (optimistic && JSON.stringify([...serverPlan(optimistic.id)]) === JSON.stringify(optimistic.path)) setOptimistic(null);
  });
  const setPlan = (id: bigint, points: Point[]) => {
    if (!scene) return;
    const path = toPath(points);
    setOptimistic({ id, path });
    setMyPlanId(id);
    void g.call(conn => conn.reducers.planMove({ sceneId: scene.id, creatureId: id, path }));
  };
  /** The plan the island at the bottom works on: the one I last touched, else any of my own creatures'. */
  const islandId = (() => {
    if (myPlanId !== undefined && planOf(myPlanId).length > 0) return myPlanId;
    return tokens.find(({ c }) => c.owner && sameId(c.owner, g.identity) && planOf(c.id).length > 0)?.c.id;
  })();
  /** Where a planning token would stand after this drop. */
  const withDrop = (points: Point[], at: Point, shift: boolean) =>
    shift || points.length === 0 ? [...points, at] : [...points.slice(0, -1), at];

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
      setDrag({ ...drag, ...toMap(e.clientX, e.clientY), shift: e.shiftKey });
    } else if (pan.current) {
      const p = pan.current;
      setView(v => ({ ...v, x: p.viewX + e.clientX - p.startX, y: p.viewY + e.clientY - p.startY }));
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    pan.current = null;
    if (!drag || !scene) return;
    const at = snapToCell(grid, drag.x, drag.y);
    const id = drag.id;
    setDrag(null);
    if (e.type === 'pointercancel') return;
    if (inEncounter(g, id)) {
      const tok = tokens.find(t => t.c.id === id);
      const points = withDrop(planOf(id), at, e.shiftKey);
      const back = tok && points.length === 1 && points[0].x === tok.x && points[0].y === tok.y;
      setPlan(id, back ? [] : points);
      return;
    }
    void g.call(conn => conn.reducers.placeToken({ sceneId: scene.id, creatureId: id, ...at }));
  };

  tokenOnScreen.px = Math.min(grid.cellW, grid.cellH) * 0.85 * view.scale;
  const strip = g.can('admin.map.scenes') && <ScenesStrip />;
  const stop = { onPointerDown: (e: PointerEvent) => e.stopPropagation(), onDoubleClick: (e: { stopPropagation: () => void }) => e.stopPropagation() };
  const sideEl = side && (
    <div data-map-ui className="absolute left-3 top-3 z-10 max-h-[calc(100%-1.5rem)] w-[min(440px,calc(100%-1.5rem))] cursor-auto space-y-2 overflow-y-auto" {...stop}>
      {side}
    </div>
  );
  const panelEl = panel && (
    <div data-map-ui className="absolute bottom-16 right-3 top-36 z-10 flex w-[min(34rem,calc(100%-1.5rem))] cursor-auto flex-col justify-start" {...stop}>
      {panel}
    </div>
  );

  // Without Sight (table.map) there's nothing to see, though the corner buttons still work.
  if (!g.can('table.map')) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {strip}
        <div className="system-panel relative grid min-h-0 flex-1 place-items-center bg-black/60">
          <p className="text-sm uppercase tracking-[0.3em] text-muted-foreground">[ You see nothing ]</p>
          <div className="absolute right-3 top-3 z-20 flex flex-col items-end gap-1">{corner}</div>
          {sideEl}
          {panelEl}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
    {strip}
    <div
      ref={boxRef}
      className={cn(
        'system-panel relative min-h-0 flex-1 touch-none select-none overflow-hidden',
        pan.current ? 'cursor-grabbing' : 'cursor-grab'
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={e => {
        if (islandId === undefined || (e.target as Element).closest('[data-map-ui]')) return;
        e.preventDefault();
        setPlan(islandId, planOf(islandId).slice(0, -1));
      }}
      onDoubleClick={() => fit()}
      onDragOver={e => {
        if (e.dataTransfer.types.includes(CREATURE_DRAG) && g.can('admin.map.tokens')) e.preventDefault();
      }}
      onDrop={e => {
        const id = e.dataTransfer.getData(CREATURE_DRAG);
        if (!id) return;
        e.preventDefault();
        if (!scene) {
          toast.error('Pick a scene from the Scenes tab first.');
          return;
        }
        const at = toMap(e.clientX, e.clientY);
        const { x, y } = snapToCell(grid, at.x, at.y);
        void g.call(conn => conn.reducers.placeToken({ sceneId: scene.id, creatureId: BigInt(id), x, y }));
      }}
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
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(to right, oklch(0.8 0.13 210 / 12%) 1px, transparent 1px), linear-gradient(to bottom, oklch(0.8 0.13 210 / 12%) 1px, transparent 1px)',
            backgroundSize: `${grid.cellW}px ${grid.cellH}px`,
            backgroundPosition: `${grid.offsetX}px ${grid.offsetY}px`,
          }}
        />
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={size.w} height={size.h}>
          {tokens.map(({ c, x, y }) => {
            let points = planOf(c.id);
            if (drag?.id === c.id && inEncounter(g, c.id)) points = withDrop(points, drag, drag.shift);
            if (points.length === 0) return null;
            const line = [{ x, y }, ...points].map(p => `${p.x},${p.y}`).join(' ');
            return (
              <polyline
                key={String(c.id)}
                points={line}
                fill="none"
                stroke="oklch(0.85 0.13 210)"
                strokeOpacity={c.id === islandId ? 0.9 : 0.5}
                strokeWidth={3 / view.scale}
                strokeDasharray={`${8 / view.scale} ${6 / view.scale}`}
                strokeLinejoin="round"
              />
            );
          })}
        </svg>
        {tokens.flatMap(({ c, x, y }) => {
          const tokenSize = Math.min(grid.cellW, grid.cellH) * 0.85;
          const canMove = g.controls(c);
          const plan = planOf(c.id);
          const head = plan[plan.length - 1];
          // My own plan moves the token and leaves a ghost behind; someone
          // else's (inner thought) leaves the token and shows a ghost ahead.
          const leading = c.id === islandId;
          const solid = drag?.id === c.id ? drag : leading && head ? head : { x, y };
          const ghost = head ? (leading ? { x, y } : head) : undefined;
          const face = c.tokenUrl ? <img src={c.tokenUrl} alt="" className="size-full object-cover" draggable={false} /> : c.name.slice(0, 2);
          const box = (p: Point) => ({
            left: p.x - tokenSize / 2,
            top: p.y - tokenSize / 2,
            width: tokenSize,
            height: tokenSize,
            fontSize: tokenSize * 0.32,
          });
          const out = [];
          if (ghost && drag?.id !== c.id) {
            out.push(
              <div
                key={`g${c.id}`}
                className={cn(
                  'pointer-events-none absolute grid place-items-center overflow-hidden rounded-full border-2 border-dashed bg-secondary font-bold opacity-40',
                  c.owner ? 'border-primary' : 'border-red-400'
                )}
                style={box(ghost)}
              >
                {face}
              </div>
            );
          }
          out.push(
            <button
              key={String(c.id)}
              title={c.name}
              className={cn(
                'absolute grid place-items-center overflow-hidden rounded-full border-2 bg-secondary font-bold shadow-lg',
                c.owner ? 'border-primary' : 'border-red-400',
                selected === c.id && 'ring-4 ring-primary/60',
                target === c.id && 'outline-dashed outline-3 outline-offset-4 outline-red-400',
                !c.alive && 'grayscale opacity-60',
                canMove ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
              )}
              style={box(solid)}
              onPointerDown={e => {
                if (e.button !== 0) return;
                e.stopPropagation();
                onSelect(c.id);
                if (!canMove) return;
                e.preventDefault();
                boxRef.current?.setPointerCapture(e.pointerId);
                setDrag({ id: c.id, ...toMap(e.clientX, e.clientY), shift: e.shiftKey });
              }}
              onDoubleClick={e => e.stopPropagation()}
            >
              {face}
              {g.controls(c) && c.maxHp > 0 && (
                <span className="absolute bottom-0 left-0 h-1 bg-red-500" style={{ width: `${Math.max(0, (c.hp / c.maxHp) * 100)}%` }} />
              )}
            </button>
          );
          return out;
        })}
      </div>

      {corner && (
        <div data-map-ui className="absolute right-3 top-3 z-20 flex flex-col items-end gap-1" onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
          {corner}
        </div>
      )}
      {sideEl}
      {panelEl}
      {islandId !== undefined && scene && <MoveIsland
        creatureId={islandId}
        points={drag?.id === islandId ? withDrop(planOf(islandId), drag, drag.shift) : planOf(islandId)}
        from={tokens.find(t => t.c.id === islandId) ?? { x: 0, y: 0 }}
        scene={scene}
        onDone={async () => {
          const path = toPath(planOf(islandId));
          const ok = await g.call(conn => conn.reducers.moveAlong({ sceneId: scene.id, creatureId: islandId, path }).then(() => true));
          if (ok) {
            setOptimistic({ id: islandId, path: [] });
            setMyPlanId(undefined);
          }
        }}
        onCancel={() => setPlan(islandId, [])}
      />}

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

/** The planned move: steps, distance and Stamina, with Done and Cancel. */
function MoveIsland({
  creatureId,
  points,
  from,
  scene,
  onDone,
  onCancel,
}: {
  creatureId: bigint;
  points: Point[];
  from: Point;
  scene: Grid & { metresPerSquare: number };
  onDone: () => void;
  onCancel: () => void;
}) {
  const g = useGame();
  const c = g.creatureById.get(creatureId);
  const metres = pathMetres(scene, from, points);
  const cost = moveCost(g, creatureId, metres);
  const tooFar = metres > cost.left + 1e-9;
  const tired = c ? c.maxStamina >= 0 && cost.stamina > c.stamina + 1e-9 : false;
  const noAp = c ? c.ap >= 0 && c.ap < cost.ap : false;
  const round = (n: number) => Math.round(n * 100) / 100;
  return (
    <div
      data-map-ui
      className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 cursor-auto items-center gap-3 rounded-lg border border-primary/40 bg-background/90 px-3 py-1.5 text-sm shadow-lg backdrop-blur"
      onPointerDown={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
    >
      <span className="font-semibold text-primary">{c?.name}</span>
      <span className="tabular-nums">{points.length} {points.length === 1 ? 'step' : 'steps'}</span>
      <span className={cn('tabular-nums', tooFar && 'text-red-400')} title={`${round(cost.left)} m left this turn`}>
        {round(metres)} m
      </span>
      <span className={cn('tabular-nums', tired && 'text-red-400')}>{round(cost.stamina)} Stamina</span>
      <span className={cn('tabular-nums', noAp && 'text-red-400')}>{cost.ap} AP</span>
      <Button size="sm" disabled={points.length === 0 || tooFar || tired || noAp} onClick={onDone}>
        <Check /> Done
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        <X /> Cancel
      </Button>
    </div>
  );
}
