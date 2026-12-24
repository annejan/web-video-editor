/** Thin layer over WebGL2: programs with uniforms by name, render targets that are reused, texture filtering. */
import type { Size } from './geometry';

/** A texture and what is known about its mipmaps. Row 0 is always the top of the picture, colours are premultiplied. */
export interface Tex extends Size {
  readonly handle: WebGLTexture;
  /** False when browsers disagree on the size in texels: such a texture may only be read by shares of its size. */
  exact: boolean;
  mipmapped: boolean;
  /** Current TEXTURE_MIN_FILTER, to avoid needless state changes. */
  minFilter: number;
}

export interface Target extends Tex {
  readonly framebuffer: WebGLFramebuffer;
  readonly deep: boolean;
  busy: boolean;
  lastUsed: number;
}

export type UniformValue = number | readonly number[] | Tex;

interface Uniform {
  location: WebGLUniformLocation;
  type: number;
  unit: number;
}

interface Program {
  handle: WebGLProgram;
  uniforms: Map<string, Uniform>;
}

/** Renders after which an unused target or texture is freed. */
export const KEEP_RENDERS = 30;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
`;

/** Covers the target with one triangle. vUv is 0,0 at the top left of the picture in the target. */
export const FULL_FRAME_VERTEX = `
out vec2 vUv;
void main() {
  vUv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0);
}`;

export class Gl {
  readonly maxTextureSize: number;
  /** A white pixel, for plain colours. */
  readonly white: Tex;
  private readonly deepFormat: boolean;
  private readonly programs = new Map<string, Program>();
  private readonly vertexArray: WebGLVertexArrayObject;
  private targets: Target[] = [];
  private renderCount = 0;

  constructor(readonly gl: WebGL2RenderingContext) {
    this.maxTextureSize = Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
    );
    this.vertexArray = gl.createVertexArray();
    gl.bindVertexArray(this.vertexArray);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.DITHER);
    gl.disable(gl.CULL_FACE);
    this.deepFormat = Boolean(gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float'))
      && this.canRenderDeep();
    this.white = this.createTexture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
  }

  /** The number of the current render; caches use it to see what has gone out of use. */
  get now(): number {
    return this.renderCount;
  }

  /** Call at the start of a render: every target becomes free again, long-unused ones are deleted. */
  beginRender(): void {
    this.renderCount++;
    this.targets = this.targets.filter((t) => {
      t.busy = false;
      if (this.renderCount - t.lastUsed <= KEEP_RENDERS) return true;
      this.deleteTarget(t);
      return false;
    });
  }

  /** Leaves the new texture bound to TEXTURE_2D. */
  createTexture(width = 1, height = 1): Tex {
    const { gl } = this;
    const handle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return { handle, width, height, exact: true, mipmapped: false, minFilter: gl.LINEAR };
  }

  /** Replaces the texture's picture. Colours arrive in sRGB, premultiplied, first row on top. */
  upload(tex: Tex, source: TexImageSource, width: number, height: number, exact = true): void {
    const { gl } = this;
    this.bindForUpload(tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    tex.width = width;
    tex.height = height;
    tex.exact = exact;
  }

  /** Gives the texture its size, for uploadRows() to fill. */
  allocate(tex: Tex, width: number, height: number): void {
    const { gl } = this;
    this.bindForUpload(tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    tex.width = width;
    tex.height = height;
  }

  /** Uploads part of a picture that has the texture's size. */
  uploadRows(tex: Tex, source: TexImageSource, first: number, count: number): void {
    const { gl } = this;
    this.bindForUpload(tex);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, first);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, first, tex.width, count, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  }

  /** Chooses between bilinear and trilinear sampling, making the mipmaps when they are wanted and not there yet. */
  setMipmaps(tex: Tex, wanted: boolean): void {
    const { gl } = this;
    const filter = wanted ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR;
    if (tex.minFilter === filter && (!wanted || tex.mipmapped)) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex.handle);
    if (wanted && !tex.mipmapped) {
      gl.generateMipmap(gl.TEXTURE_2D);
      tex.mipmapped = true;
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    tex.minFilter = filter;
  }

  /**
   * A target with undefined content. `deep` asks for 16-bit floats, so that a chain of effects does not cause
   * banding; it falls back to 8 bits where the browser cannot draw to those.
   */
  acquire(width: number, height: number, deep: boolean): Target {
    const w = Math.max(1, Math.min(this.maxTextureSize, Math.round(width)));
    const h = Math.max(1, Math.min(this.maxTextureSize, Math.round(height)));
    const wantDeep = deep && this.deepFormat;
    let target = this.targets.find((t) => !t.busy && t.width === w && t.height === h && t.deep === wantDeep);
    if (!target) {
      target = this.createTarget(w, h, wantDeep);
      this.targets.push(target);
    }
    target.busy = true;
    target.lastUsed = this.renderCount;
    return target;
  }

  release(target: Target): void {
    target.busy = false;
  }

  /** Makes a target (null = the canvas) the destination of the next draw or clear. */
  bind(target: Target | null): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null);
    if (target) {
      gl.viewport(0, 0, target.width, target.height);
      target.mipmapped = false;
    } else {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }
  }

  clear(target: Target, r: number, g: number, b: number, a: number): void {
    this.bind(target);
    this.gl.clearColor(r, g, b, a);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  /** Same size and format only. */
  copy(from: Target, to: Target): void {
    const { gl } = this;
    this.bind(to);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.framebuffer);
    gl.blitFramebuffer(0, 0, from.width, from.height, 0, 0, to.width, to.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  /** Runs a fragment shader over the whole target. */
  pass(target: Target | null, fragment: string, uniforms: Record<string, UniformValue>): void {
    this.draw(target, FULL_FRAME_VERTEX, fragment, uniforms, 3, false);
  }

  /** `blend` puts the result over what is there; otherwise it replaces it. */
  draw(
    target: Target | null, vertex: string, fragment: string, uniforms: Record<string, UniformValue>,
    vertices: number, blend: boolean,
  ): void {
    const { gl } = this;
    const program = this.program(vertex, fragment);
    gl.useProgram(program.handle);
    for (const [name, value] of Object.entries(uniforms)) this.setUniform(program, name, value);
    this.bind(target);
    if (blend) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.disable(gl.BLEND);
    }
    gl.drawArrays(vertices === 3 ? gl.TRIANGLES : gl.TRIANGLE_STRIP, 0, vertices);
  }

  dispose(): void {
    const { gl } = this;
    for (const t of this.targets) this.deleteTarget(t);
    this.targets = [];
    for (const p of this.programs.values()) gl.deleteProgram(p.handle);
    this.programs.clear();
    gl.deleteTexture(this.white.handle);
    gl.deleteVertexArray(this.vertexArray);
  }

  private bindForUpload(tex: Tex): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex.handle);
    // Both are ignored for an ImageBitmap, which is stored upright and premultiplied by default.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    tex.mipmapped = false;
  }

  private setUniform(program: Program, name: string, value: UniformValue): void {
    const { gl } = this;
    const uniform = program.uniforms.get(name);
    if (!uniform) return;
    const { location, type } = uniform;
    if (typeof value === 'number') {
      if (type === gl.FLOAT) gl.uniform1f(location, value);
      else if (type === gl.UNSIGNED_INT) gl.uniform1ui(location, value);
      else gl.uniform1i(location, value);
    } else if ('handle' in value) {
      gl.activeTexture(gl.TEXTURE0 + uniform.unit);
      gl.bindTexture(type === gl.SAMPLER_3D ? gl.TEXTURE_3D : gl.TEXTURE_2D, value.handle);
      gl.uniform1i(location, uniform.unit);
    } else if (type === gl.FLOAT_VEC2) gl.uniform2fv(location, value);
    else if (type === gl.FLOAT_VEC3) gl.uniform3fv(location, value);
    else if (type === gl.FLOAT_VEC4) gl.uniform4fv(location, value);
    else if (type === gl.FLOAT_MAT2) gl.uniformMatrix2fv(location, false, value);
    else if (type === gl.INT_VEC2) gl.uniform2iv(location, value);
    else gl.uniform1fv(location, value);
  }

  private program(vertex: string, fragment: string): Program {
    const key = `${vertex}\0${fragment}`;
    let program = this.programs.get(key);
    if (!program) {
      program = this.compile(vertex, fragment);
      this.programs.set(key, program);
    }
    return program;
  }

  private compile(vertex: string, fragment: string): Program {
    const { gl } = this;
    const handle = gl.createProgram();
    const shaders = ([[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const).map(([type, source]) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('The graphics context was lost.');
      gl.shaderSource(shader, HEADER + source);
      gl.compileShader(shader);
      gl.attachShader(handle, shader);
      return shader;
    });
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS) && !gl.isContextLost()) {
      const log = [...shaders.map((s) => gl.getShaderInfoLog(s)), gl.getProgramInfoLog(handle)].filter(Boolean).join('\n');
      throw new Error(`A shader did not compile: ${log}`);
    }
    for (const shader of shaders) gl.deleteShader(shader);

    const uniforms = new Map<string, Uniform>();
    const count = (gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS) as number | null) ?? 0;
    let unit = 0;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(handle, i);
      const location = info && gl.getUniformLocation(handle, info.name);
      if (!info || !location) continue;
      uniforms.set(info.name.replace('[0]', ''), {
        location, type: info.type, unit: info.type === gl.SAMPLER_2D || info.type === gl.SAMPLER_3D ? unit++ : 0,
      });
    }
    return { handle, uniforms };
  }

  /** A target of the caller's own, outside the pool that acquire() draws from. */
  createTarget(width: number, height: number, deep: boolean): Target {
    const { gl } = this;
    const tex = this.createTexture(width, height);
    if (deep) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0);
    return { ...tex, framebuffer, deep, busy: false, lastUsed: this.renderCount };
  }

  deleteTarget(target: Target): void {
    this.gl.deleteFramebuffer(target.framebuffer);
    this.gl.deleteTexture(target.handle);
  }

  private canRenderDeep(): boolean {
    const { gl } = this;
    const probe = this.createTarget(4, 4, true);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    this.deleteTarget(probe);
    return complete;
  }
}
