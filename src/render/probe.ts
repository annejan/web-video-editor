/** Reads finished pictures back from the graphics card, reduced, without making it or the page wait. */
import type { PictureListener } from '../core/contracts';
import type { Size } from './geometry';
import type { Gl, Target } from './gl';

/** Enough for every column of a scope, and little enough to read thirty times a second. */
const MAX_WIDTH = 480;
const MAX_PIXELS = 480 * 270;
/** Milliseconds between looks whether the graphics card is done. */
const POLL = 3;

/** Picks single pixels: a mean of several would be a colour that is not in the picture. */
const REDUCE = `
uniform sampler2D uPicture;
uniform vec2 uStep;
out vec4 outColour;
void main() { outColour = texelFetch(uPicture, ivec2(gl_FragCoord.xy * uStep), 0); }`;

export function reducedSize({ width, height }: Size): Size {
  const factor = Math.min(1, MAX_WIDTH / width, Math.sqrt(MAX_PIXELS / (width * height)));
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}

export class FrameProbe {
  /** Holds the newest picture, also when the one before it is still on its way. */
  private reduced: Target | null = null;
  private readonly buffer: WebGLBuffer;
  private reading = false;
  private waiting = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly gl: Gl, private readonly listener: PictureListener) {
    this.buffer = gl.gl.createBuffer();
  }

  take(frame: Target): void {
    const { width, height } = reducedSize(frame);
    if (this.reduced?.width !== width || this.reduced.height !== height) {
      if (this.reduced) this.gl.deleteTarget(this.reduced);
      this.reduced = this.gl.createTarget(width, height, false);
    }
    this.gl.pass(this.reduced, REDUCE, { uPicture: frame, uStep: [frame.width / width, frame.height / height] });
    if (this.reading) this.waiting = true;
    else this.read(this.reduced);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    if (this.gl.gl.isContextLost()) return;
    if (this.reduced) this.gl.deleteTarget(this.reduced);
    this.gl.gl.deleteBuffer(this.buffer);
  }

  private read(target: Target): void {
    const { gl } = this.gl;
    const { width, height } = target;
    const pixels = new Uint8Array(width * height * 4);
    this.reading = true;
    this.waiting = false;
    this.gl.bind(target);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, pixels.length, gl.STREAM_READ);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();

    const look = (): void => {
      if (this.disposed || !done || gl.isContextLost()) return;
      if (gl.getSyncParameter(done, gl.SYNC_STATUS) !== gl.SIGNALED) {
        this.timer = setTimeout(look, POLL);
        return;
      }
      gl.deleteSync(done);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.reading = false;
      if (this.waiting && this.reduced) this.read(this.reduced);
      this.listener({ width, height, pixels });
    };
    this.timer = setTimeout(look, POLL);
  }
}
