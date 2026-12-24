/** Lays titles out in project pixels and draws them at any resolution with Canvas2D. */
import type { TitleStyle } from '../core/types';
import type { Size } from './geometry';

type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface Line {
  text: string;
  /** From the content's top left corner to the start of the baseline. */
  x: number;
  y: number;
  /** Reach of the letters above and below the baseline, without the outline. Both 0 for an empty line. */
  ascent: number;
  descent: number;
  direction: 'ltr' | 'rtl';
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

/** The first strong character decides, as with dir="auto" in HTML: a letter, or one of the invisible direction marks. */
const STRONG = /[\p{L}\u200e\u200f\u061c]/u;
const RIGHT_TO_LEFT = new RegExp(String.raw`[\u200f\u061c\p{Script=Adlam}\p{Script=Arabic}\p{Script=Hanifi_Rohingya}\p{Script=Hebrew}`
  + String.raw`\p{Script=Mandaic}\p{Script=Mende_Kikakui}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Syriac}\p{Script=Thaana}]`, 'u');

export function lineDirection(text: string): 'ltr' | 'rtl' {
  const first = STRONG.exec(text)?.[0];
  return first !== undefined && RIGHT_TO_LEFT.test(first) ? 'rtl' : 'ltr';
}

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

const shadowReach = (title: TitleStyle): number => (title.shadow ? (SHADOW_OFFSET + 1.5 * SHADOW_BLUR) * title.fontSize : 0);

/** Room between the text and the edge of the title. */
export function boxPadding({ outlineWidth, boxColor, fontSize }: TitleStyle): { x: number; y: number } {
  return {
    x: outlineWidth + (boxColor ? BOX_PADDING_X * fontSize : 0),
    y: outlineWidth + (boxColor ? BOX_PADDING_Y * fontSize : 0),
  };
}

/** Measures the width of single lines in the font of a title, until something else is measured or drawn. */
export function textMeter(title: TitleStyle): (line: string) => number {
  const ctx = scratchContext();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  setFont(ctx, title);
  return (line) => {
    ctx.direction = lineDirection(line);
    return ctx.measureText(line).width;
  };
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
  const directions = texts.map(lineDirection);
  const metrics = texts.map((text, i) => {
    ctx.direction = directions[i]!;
    return ctx.measureText(text);
  });
  const blockWidth = Math.max(0, ...metrics.map((m) => m.width));
  const advance = title.fontSize * title.lineHeight;
  const { x: padX, y: padY } = boxPadding(title);
  const width = blockWidth + 2 * padX;
  const height = advance * texts.length + 2 * padY;

  let overX = 0;
  let overY = 0;
  const lines = texts.map((text, i): Line => {
    const m = metrics[i] as TextMetrics;
    const free = blockWidth - m.width;
    const x = padX + (title.align === 'left' ? 0 : title.align === 'right' ? free : free / 2);
    const y = padY + advance * i + (advance + baseline) / 2;
    const inked = text.trim() !== '';
    if (inked) {
      const ink = title.outlineWidth;
      overX = Math.max(overX, m.actualBoundingBoxLeft + ink - x, x + m.actualBoundingBoxRight + ink - width);
      overY = Math.max(overY, m.actualBoundingBoxAscent + ink - y, y + m.actualBoundingBoxDescent + ink - height);
    }
    return {
      text, x, y, direction: directions[i]!,
      ascent: inked ? m.actualBoundingBoxAscent : 0, descent: inked ? m.actualBoundingBoxDescent : 0,
    };
  });
  const shadow = shadowReach(title);
  // One more pixel, for the soft edge of the glyphs.
  return { lines, width, height, marginX: overX + shadow + 1, marginY: overY + shadow + 1 };
}

/** Size of a title in project pixels at scale 1: its text with outline and box, without the shadow. */
export function measureTitle(title: TitleStyle): Size {
  const { width, height } = layoutTitle(title);
  return { width, height };
}

/** A title at some resolution. */
export interface TitleRaster extends Size {
  layout: TitleLayout;
  /** Texels per project pixel. */
  scale: number;
}

/**
 * Size of the picture of a title at a resolution. `parity` is the output size: with an even difference between the
 * two sizes a centred title lands on whole output pixels and stays sharp.
 */
export function titleRaster(layout: TitleLayout, scale: number, parity: Size): TitleRaster {
  const fitParity = (size: number, output: number) => {
    const whole = Math.max(1, Math.ceil(size * scale));
    return whole + ((whole + output) % 2);
  };
  return {
    layout, scale,
    width: fitParity(layout.width + 2 * layout.marginX, parity.width),
    height: fitParity(layout.height + 2 * layout.marginY, parity.height),
  };
}

/** Draws a part of the title on the scratch canvas, which it returns; null when the part is empty. */
export function drawTitle(
  title: TitleStyle, { layout, scale, width, height }: TitleRaster, part: { x: number; y: number } & Size,
): HTMLCanvasElement | OffscreenCanvas | null {
  const originX = (width - layout.width * scale) / 2 - part.x;
  const originY = (height - layout.height * scale) / 2 - part.y;
  const box = title.boxColor && title.boxOpacity > 0 ? title.boxColor : null;
  const reach = title.outlineWidth + shadowReach(title) + 1;
  const lines = layout.lines.filter(({ y, ascent, descent }) => (ascent + descent > 0)
    && originY + (y + descent + reach) * scale > 0 && originY + (y - ascent - reach) * scale < part.height);
  if (!box && lines.length === 0) return null;

  const ctx = scratchContext();
  const { canvas } = ctx;
  canvas.width = part.width;
  canvas.height = part.height;
  setFont(ctx, title);
  ctx.setTransform(scale, 0, 0, scale, originX, originY);

  if (box) {
    ctx.globalAlpha = Math.min(1, title.boxOpacity);
    ctx.fillStyle = box;
    ctx.fillRect(0, 0, layout.width, layout.height);
    ctx.globalAlpha = 1;
  }
  ctx.lineJoin = 'round';
  // Half of the stroke is under the letters.
  ctx.lineWidth = 2 * title.outlineWidth;
  ctx.strokeStyle = title.outlineColor;
  ctx.fillStyle = title.color;
  const outlined = title.outlineWidth > 0;
  const each = (draw: (line: Line) => void) => lines.forEach((line) => {
    ctx.direction = line.direction;
    draw(line);
  });

  if (title.shadow) {
    // Only the shadow: the letters that cast it are drawn outside the canvas.
    const away = width + 2 * layout.marginX * scale;
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, originX - away, originY);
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
  return canvas;
}
