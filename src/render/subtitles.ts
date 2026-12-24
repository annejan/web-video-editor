/** Makes a title of a subtitle: divided into lines that fit, and in its place. Everything after that is the title's path. */
import type { Scene, SceneLayer } from '../core/contracts';
import type { SubtitleStyle, TitleStyle } from '../core/types';
import type { Size } from './geometry';
import { wrapText } from './text-wrap';
import { boxPadding, measureTitle, textMeter } from './titles';

/** Part of the frame's width that text may take at least, whatever the margins are. */
const LEAST_WIDTH = 0.2;
/** Each step makes the letters this much smaller, until all lines are inside the frame. */
const SMALLER = 0.85;
const MOST_STEPS = 24;

export interface PlacedSubtitle {
  title: TitleStyle;
  /** Project pixels from the centre of the frame to the centre of the text. */
  x: number;
  y: number;
}

function place(text: string, style: SubtitleStyle, frame: Size): PlacedSubtitle {
  const { position, margin, sideMargin, ...look } = style;
  const side = Math.min(sideMargin, (frame.width * (1 - LEAST_WIDTH)) / 2);
  const room = { width: frame.width - 2 * side, height: Math.max(frame.height / 2, frame.height - 2 * margin) };
  let title: TitleStyle = { ...look, text };
  let size = { width: 0, height: 0 };
  for (let step = 0; step < MOST_STEPS; step++) {
    const smaller = SMALLER ** step;
    title = { ...look, text, fontSize: look.fontSize * smaller, outlineWidth: look.outlineWidth * smaller };
    title.text = wrapText(text, Math.max(1, room.width - 2 * boxPadding(title).x), textMeter(title)).join('\n');
    size = measureTitle(title);
    if (size.height <= room.height && size.width <= room.width + 1) break;
  }
  const sideways = (frame.width - size.width) / 2 - side;
  const upright = Math.max(0, (frame.height - size.height) / 2 - margin);
  return {
    title,
    // Whole pixels, so that the letters stay as sharp as those of a title in the middle.
    x: Math.round(style.align === 'left' ? -sideways : style.align === 'right' ? sideways : 0),
    y: Math.round(position === 'top' ? -upright : position === 'bottom' ? upright : 0),
  };
}

let last: { text: string; style: SubtitleStyle; width: number; height: number; placed: PlacedSubtitle } | null = null;

/** The same subtitle is asked for in every frame that it is shown. */
export function placeSubtitle(text: string, style: SubtitleStyle, { width, height }: Size): PlacedSubtitle {
  if (last?.text !== text || last.style !== style || last.width !== width || last.height !== height) {
    last = { text, style, width, height, placed: place(text, style, { width, height }) };
  }
  return last.placed;
}

/** The layer as a title. */
export function subtitleLayer(layer: SceneLayer, scene: Scene): SceneLayer {
  if (layer.content.kind !== 'subtitle') return layer;
  const { title, x, y } = placeSubtitle(layer.content.text, layer.content.style, scene);
  return { ...layer, content: { kind: 'title', title }, x, y };
}
