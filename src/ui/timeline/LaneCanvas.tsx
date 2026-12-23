import { memo, useLayoutEffect, useRef } from 'react';
import { LanePainter } from './lane-painter';
import type { LaneScene } from './lane-painter';

interface Props extends LaneScene {
  /** Pixels from the strip's origin. */
  left: number;
  /** Device pixels per CSS pixel; another value means that everything has to be drawn again. */
  ratio: number;
}

export const LaneCanvas = memo(function LaneCanvas({ left, ...scene }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const painter = useRef<LanePainter | null>(null);
  // Rendered only when something in the props has changed, and then the canvas is out of date.
  useLayoutEffect(() => {
    painter.current ??= new LanePainter(ref.current!);
    painter.current.draw(scene);
  });
  useLayoutEffect(() => () => {
    painter.current?.dispose();
    painter.current = null;
  }, []);
  return <canvas ref={ref} className="tl-lane-canvas" style={{ left }} aria-hidden="true" />;
});
