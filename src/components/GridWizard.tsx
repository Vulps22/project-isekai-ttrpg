import { useId, type PointerEvent } from 'react';
import type { Grid } from '@/game/rules';

/** The wizard's box, corner to corner, in map pixels. It always covers 3 × 3 squares. */
export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const HANDLE = 28;
const MIN = 12;
// Each handle is a square with the quarter inside the box cut away.
const CLIP = {
  tl: 'polygon(0 0, 100% 0, 100% 50%, 50% 50%, 50% 100%, 0 100%)',
  br: 'polygon(50% 0, 100% 0, 100% 100%, 0 100%, 0 50%, 50% 50%)',
};

/**
 * Drawn inside the scaled map layer: the grid as dotted white lines over a
 * faint white wash, and the 3 × 3 box with handles at its top-left and
 * bottom-right corners. Dragging a handle resizes and moves the grid to match.
 */
export function GridWizard({
  box,
  grid,
  scale,
  toMap,
  onChange,
}: {
  box: Box;
  grid: Grid;
  scale: number;
  toMap: (clientX: number, clientY: number) => { x: number; y: number };
  onChange: (box: Box) => void;
}) {
  const id = `grid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const px = 1 / scale;
  const size = HANDLE * px;

  const handle = (corner: 'tl' | 'br') => {
    const x = corner === 'tl' ? box.x1 : box.x2;
    const y = corner === 'tl' ? box.y1 : box.y2;
    const move = (e: PointerEvent) => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const p = toMap(e.clientX, e.clientY);
      onChange(
        corner === 'tl'
          ? { ...box, x1: Math.min(p.x, box.x2 - MIN), y1: Math.min(p.y, box.y2 - MIN) }
          : { ...box, x2: Math.max(p.x, box.x1 + MIN), y2: Math.max(p.y, box.y1 + MIN) }
      );
    };
    return (
      <div
        data-map-ui
        className="absolute cursor-move bg-primary shadow"
        style={{ left: x - size / 2, top: y - size / 2, width: size, height: size, clipPath: CLIP[corner] }}
        onPointerDown={e => {
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={move}
        onPointerUp={e => e.currentTarget.releasePointerCapture(e.pointerId)}
        onDoubleClick={e => e.stopPropagation()}
      />
    );
  };

  return (
    <>
      <svg className="pointer-events-none absolute inset-0 size-full">
        <defs>
          <pattern id={id} width={grid.cellW} height={grid.cellH} x={grid.offsetX} y={grid.offsetY} patternUnits="userSpaceOnUse">
            <path
              d={`M 0 0 L ${grid.cellW} 0 M 0 0 L 0 ${grid.cellH}`}
              fill="none"
              stroke="white"
              strokeOpacity={0.9}
              strokeWidth={px}
              strokeDasharray={`${3 * px} ${3 * px}`}
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="white" fillOpacity={0.12} />
        <rect width="100%" height="100%" fill={`url(#${id})`} />
      </svg>
      <div
        className="pointer-events-none absolute border-primary bg-primary/10"
        style={{ left: box.x1, top: box.y1, width: box.x2 - box.x1, height: box.y2 - box.y1, borderWidth: 2 * px }}
      />
      {handle('tl')}
      {handle('br')}
    </>
  );
}
