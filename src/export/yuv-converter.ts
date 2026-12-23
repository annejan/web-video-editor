import { ContextLostError, ExportError } from './errors';

const VERTEX = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`;

/**
 * Every output pixel holds four bytes of an NV12 picture: first the rows of brightness, then the rows with
 * colour pairs at half the resolution. The colour samples sit between two rows on the left column, where decoders
 * expect them.
 */
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform ivec2 size;
uniform vec3 weights;
out vec4 bytes;

vec3 at(int x, int y) {
  return texelFetch(picture, clamp(ivec2(x, y), ivec2(0), size - 1), 0).rgb;
}

float luma(vec3 c) {
  return (16.0 + 219.0 * dot(c, weights)) / 255.0;
}

vec2 chroma(int x, int y) {
  vec3 c = (at(x - 1, y) + 2.0 * at(x, y) + at(x + 1, y)
    + at(x - 1, y + 1) + 2.0 * at(x, y + 1) + at(x + 1, y + 1)) / 8.0;
  float brightness = dot(c, weights);
  return (128.0 + 224.0 * vec2((c.b - brightness) / (1.0 - weights.b), (c.r - brightness) / (1.0 - weights.r)) * 0.5) / 255.0;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int x = p.x * 4;
  if (p.y < size.y) {
    bytes = vec4(luma(at(x, p.y)), luma(at(x + 1, p.y)), luma(at(x + 2, p.y)), luma(at(x + 3, p.y)));
  } else {
    int y = (p.y - size.y) * 2;
    bytes = vec4(chroma(x, y), chroma(x + 2, y));
  }
}`;

const LUMA_WEIGHTS = { bt709: [0.2126, 0.7152, 0.0722], smpte170m: [0.299, 0.587, 0.114] } as const;

/** BT.709, except that VP8 by definition holds the older BT.601 matrix, whatever the file says. */
export const outputColorSpace = (codec: string) => ({
  primaries: 'bt709', transfer: 'bt709', matrix: codec === 'vp8' ? 'smpte170m' : 'bt709', fullRange: false,
} as const);

/**
 * Marks a VP9 key frame as BT.709 when the encoder left the colour space open, as Firefox's does. Many players
 * believe the frame rather than the file around it, and take small pictures for BT.601.
 */
export function markVp9ColorSpace(data: Uint8Array): void {
  // Frame marker, profile 0, key frame, start code; then three bits of colour space, 0 for unknown and 2 for BT.709.
  const isKeyFrame = (data[0]! & 0b1111_1100) === 0b1000_0000 && data[1] === 0x49 && data[2] === 0x83 && data[3] === 0x42;
  if (isKeyFrame && data[4]! >> 5 === 0) data[4]! |= 2 << 5;
}

/**
 * Makes video frames with limited range, what every player and television takes for granted. Browsers left to
 * convert a canvas themselves write full range, which many players show with crushed blacks.
 */
export class YuvConverter {
  private gl: WebGL2RenderingContext;
  private readonly stride: number;
  private readonly rows: number;
  private readonly pixels: Uint8Array<ArrayBuffer>;

  /** Width and height must be even. */
  constructor(
    private readonly width: number, private readonly height: number,
    private readonly colorSpace: ReturnType<typeof outputColorSpace>,
  ) {
    this.stride = Math.ceil(width / 4) * 4;
    this.rows = height * 1.5;
    this.pixels = new Uint8Array(this.stride * this.rows);
    this.gl = this.createContext();
  }

  /** Reads the canvas as it is now. `timestamp` and `duration` in microseconds. */
  convert(canvas: OffscreenCanvas, timestamp: number, duration: number): VideoFrame {
    if (this.gl.isContextLost()) this.gl = this.createContext();
    const { gl } = this;
    // Neither brightness nor colour is ever 0. While the graphics driver restarts, reading does nothing, and the buffer
    // still holds the picture before.
    const last = this.pixels.length - 1;
    this.pixels[0] = 0;
    this.pixels[last] = 0;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, this.stride / 4, this.rows, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
    if (this.pixels[0] === 0 || this.pixels[last] === 0 || gl.isContextLost()) throw new ContextLostError();
    return new VideoFrame(this.pixels, {
      format: 'NV12',
      codedWidth: this.width,
      codedHeight: this.height,
      layout: [{ offset: 0, stride: this.stride }, { offset: this.stride * this.height, stride: this.stride }],
      colorSpace: this.colorSpace,
      timestamp,
      duration,
    });
  }

  dispose(): void {
    // Browsers allow a page only a few contexts, and collect forgotten ones late.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  private createContext(): WebGL2RenderingContext {
    const canvas = new OffscreenCanvas(1, 1);
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
    if (!gl) throw new ExportError('This browser cannot use WebGL 2, which is needed to export video.');
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`The colour conversion does not compile: ${gl.getProgramInfoLog(program)}`);
    }
    gl.useProgram(program);
    gl.uniform2i(gl.getUniformLocation(program, 'size'), this.width, this.height);
    gl.uniform3fv(gl.getUniformLocation(program, 'weights'), LUMA_WEIGHTS[this.colorSpace.matrix]);

    const nearest = () => {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    };
    const target = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, target);
    nearest();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, this.stride / 4, this.rows);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.viewport(0, 0, this.stride / 4, this.rows);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    nearest();
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    return gl;
  }
}
