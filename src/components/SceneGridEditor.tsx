import { useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { GridWizard, type Box } from '@/components/GridWizard';
import { gridFromBox, type Grid } from '@/game/rules';

/** The grid wizard over a scene's image, for the admin scene panel. */
export function SceneGridEditor({
  imageUrl,
  grid,
  onSave,
  onCancel,
}: {
  imageUrl: string;
  grid: Grid;
  onSave: (grid: Grid) => void;
  onCancel: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [scale, setScale] = useState(1);
  const [box, setBox] = useState<Box | null>(null);
  const live = box ? gridFromBox(box.x1, box.y1, box.x2, box.y2) : grid;

  const toMap = (clientX: number, clientY: number) => {
    const r = layer.current!.getBoundingClientRect();
    return { x: (clientX - r.left) / scale, y: (clientY - r.top) / scale };
  };

  const loaded = (w: number, h: number, boxWidth: number) => {
    const s = Math.min(1, boxWidth / w);
    setSize({ w, h });
    setScale(s);
    // Start the box on the 3 × 3 squares nearest the middle of the image.
    const col = Math.floor((w / 2 - grid.offsetX) / grid.cellW) - 1;
    const row = Math.floor((h / 2 - grid.offsetY) / grid.cellH) - 1;
    const x1 = grid.offsetX + col * grid.cellW;
    const y1 = grid.offsetY + row * grid.cellH;
    setBox({ x1, y1, x2: x1 + grid.cellW * 3, y2: y1 + grid.cellH * 3 });
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">Drag the corners so the box covers 3 × 3 squares</span>
        <Button size="icon-sm" variant="ghost" title="Zoom out" onClick={() => setScale(s => s / 1.25)}><Minus /></Button>
        <span className="w-10 text-center tabular-nums">{Math.round(scale * 100)}%</span>
        <Button size="icon-sm" variant="ghost" title="Zoom in" onClick={() => setScale(s => s * 1.25)}><Plus /></Button>
        <Button size="sm" className="ml-auto" disabled={!box} onClick={() => onSave(live)}>Save grid</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
      <div className="max-h-[70vh] overflow-auto rounded-lg border bg-black/40">
        <div style={size ? { width: size.w * scale, height: size.h * scale } : undefined}>
          <div
            ref={layer}
            className="relative origin-top-left select-none"
            style={size ? { width: size.w, height: size.h, transform: `scale(${scale})` } : undefined}
          >
            <img
              src={imageUrl}
              alt="This image didn't load. Check the URL."
              className="block max-w-none"
              draggable={false}
              onLoad={e => {
                const img = e.currentTarget;
                loaded(img.naturalWidth || 1000, img.naturalHeight || 700, img.closest('.overflow-auto')!.clientWidth);
              }}
            />
            {box && <GridWizard box={box} grid={live} scale={scale} toMap={toMap} onChange={setBox} />}
          </div>
        </div>
      </div>
    </div>
  );
}
