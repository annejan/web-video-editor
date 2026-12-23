/** Lays titles out in project pixels and draws them at any resolution with Canvas2D. */
import type { TitleStyle } from '../core/types';
import type { Size } from './geometry';

type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface Line {
  text: string;
  /** From the content's top left corner to the start of the baseline. */
  x: number;
  y: number;
}

export interface TitleLayout extends Size {
  lines: Line[];
  /** Room on each side for shadows and for glyphs that reach outside their line. */
  marginX: number;
  marginY: number;
}

/** In multiples of the font size. */
const BOX_PADDING_X = 0.3;
const BOX_PADDING_Y = 0.15;
const SHADOW_OFFSET = 0.06;
const SHADOW_BLUR = 0.12;
const SHADOW_COLOR = 'rgba(0, 0, 0, 0.65)';

let scratch: Canvas2D | null = null;

/** One canvas for all titles: each picture is copied to a texture before the next is drawn. */
function scratchContext(): Canvas2D {
  if (!scratch) {
    const canvas = typeof OffscreenCanvas === 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(1, 1);
    scratch = canvas.getContext('2d') as Canvas2D | null;
    if (!scratch) throw new Error('This browser cannot draw text.');
  }
  return scratch;
}

function setFont(ctx: Canvas2D, title: TitleStyle, size = title.fontSize): void {
  ctx.font = `${title.italic ? 'italic ' : ''}${title.bold ? 'bold ' : ''}${size}px ${title.fontFamily || 'sans-serif'}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fontKerning = 'normal';
  // Glyph widths that do not depend on the resolution: line widths are the same in preview and export.
  if ('textRendering' in ctx) ctx.textRendering = 'geometricPrecision';
}

export function layoutTitle(title: TitleStyle): TitleLayout {
  const ctx = scratchContext();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Browsers round these two to whole pixels, which would move the text when a small title is enlarged.
  setFont(ctx, title, 1000);
  const { fontBoundingBoxAscent, fontBoundingBoxDescent } = ctx.measureText('x');
  const baseline = ((fontBoundingBoxAscent - fontBoundingBoxDescent) / 1000) * title.fontSize;
  setFont(ctx, title);
  const texts = title.text.split(/\r\n|\r|\n/);
  const metrics = texts.map((text) => ctx.measureText(text));
  const blockWidth = Math.max(0, ...metrics.map((m) => m.width));
  const advance = title.fontSize * title.lineHeight;
  const padX = title.outlineWidth + (title.boxColor ? BOX_PADDING_X * title.fontSize : 0);
  const padY = title.outlineWidth + (title.boxColor ? BOX_PADDING_Y * title.fontSize : 0);
  const width = blockWidth + 2 * padX;
  const height = advance * texts.length + 2 * padY;

  let overX = 0;
  let overY = 0;
  const lines = texts.map((text, i): Line => {
    const m = metrics[i] as TextMetrics;
    const free = blockWidth - m.width;
    const x = padX + (title.align === 'left' ? 0 : title.align === 'right' ? free : free / 2);
    const y = padY + advance * i + (advance + baseline) / 2;
    if (text.trim()) {
      const ink = title.outlineWidth;
      overX = Math.max(overX, m.actualBoundingBoxLeft + ink - x, x + m.actualBoundingBoxRight + ink - width);
      overY = Math.max(overY, m.actualBoundingBoxAscent + ink - y, y + m.actualBoundingBoxDescent + ink - height);
    }
    return { text, x, y };
  });
  const shadow = title.shadow ? (SHADOW_OFFSET + 1.5 * SHADOW_BLUR) * title.fontSize : 0;
  // One more pixel, for the soft edge of the glyphs.
  return { lines, width, height, marginX: overX + shadow + 1, marginY: overY + shadow + 1 };
}

/** Size of a title in project pixels at scale 1: its text with outline and box, without the shadow. */
export function measureTitle(title: TitleStyle): Size {
  const { width, height } = layoutTitle(title);
  return { width, height };
}

export interface TitleRaster {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  width: number;
  height: number;
  /** Texels per project pixel; less than asked for when the picture would exceed maxSize. */
  scale: number;
}

/**
 * Draws the title in the middle of the scratch canvas. `parity` is the output size: with an even difference between
 * the two sizes a centred title lands on whole output pixels and stays sharp.
 */
export function rasteriseTitle(
  title: TitleStyle, layout: TitleLayout, wantedScale: number, parity: Size, maxSize: number,
): TitleRaster {
  const full: Size = { width: layout.width + 2 * layout.marginX, height: layout.height + 2 * layout.marginY };
  const scale = Math.min(wantedScale, (maxSize - 2) / full.width, (maxSize - 2) / full.height);
  const fitParity = (size: number, output: number) => {
    const whole = Math.max(1, Math.ceil(size));
    return whole + ((whole + output) % 2);
  };
  const width = fitParity(full.width * scale, parity.width);
  const height = fitParity(full.height * scale, parity.height);

  const ctx = scratchContext();
  const { canvas } = ctx;
  canvas.width = width;
  canvas.height = height;
  setFont(ctx, title);
  ctx.setTransform(scale, 0, 0, scale, (width - layout.width * scale) / 2, (height - layout.height * scale) / 2);

  if (title.boxColor && title.boxOpacity > 0) {
    ctx.globalAlpha = Math.min(1, title.boxOpacity);
    ctx.fillStyle = title.boxColor;
    ctx.fillRect(0, 0, layout.width, layout.height);
    ctx.globalAlpha = 1;
  }
  ctx.lineJoin = 'round';
  // Half of the stroke is under the letters.
  ctx.lineWidth = 2 * title.outlineWidth;
  ctx.strokeStyle = title.outlineColor;
  ctx.fillStyle = title.color;
  const outlined = title.outlineWidth > 0;
  const each = (draw: (line: Line) => void) => layout.lines.forEach((line) => { if (line.text.trim()) draw(line); });

  if (title.shadow) {
    // Only the shadow: the letters that cast it are drawn outside the canvas.
    const away = width + 2 * layout.marginX * scale;
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, ctx.getTransform().e - away, ctx.getTransform().f);
    ctx.shadowColor = SHADOW_COLOR;
    // Shadow lengths do not follow the transform.
    ctx.shadowOffsetX = away + SHADOW_OFFSET * title.fontSize * scale;
    ctx.shadowOffsetY = SHADOW_OFFSET * title.fontSize * scale;
    ctx.shadowBlur = SHADOW_BLUR * title.fontSize * scale;
    each((l) => (outlined ? ctx.strokeText(l.text, l.x, l.y) : ctx.fillText(l.text, l.x, l.y)));
    ctx.restore();
  }
  if (outlined) each((l) => ctx.strokeText(l.text, l.x, l.y));
  each((l) => ctx.fillText(l.text, l.x, l.y));
  return { canvas, width, height, scale };
}
