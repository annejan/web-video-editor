/** Textures of the tables that colour effects read: curves and look-up tables, kept for as long as they are in use. */
import { CURVE_ENTRIES, curveTable } from '../core/curves';
import { lutValues } from '../core/lut';
import type { CurvePoint, Lut } from '../core/types';
import { TABLE_WIDTH } from './colour-shaders';
import { type Gl, KEEP_RENDERS, type Tex } from './gl';

/** For the shader: the table and the number of its entries, along each side for a cube. */
type Table = { uTable: Tex; uSize: number };

export class ColourTables {
  /** By the document's own object, which is another one after every change. */
  private readonly entries = new Map<object, { table: Table; lastUsed: number }>();

  constructor(private readonly gl: Gl) {}

  curves(curves: Readonly<Record<string, readonly CurvePoint[]>>): Table {
    return this.find(curves, () => this.list(curveTable(curves), CURVE_ENTRIES));
  }

  lut(lut: Lut): Table {
    return this.find(lut, () => (lut.dimensions === 3 ? this.cube(lutValues(lut), lut.size) : this.list(lutValues(lut), lut.size)));
  }

  /** Frees what has not been drawn with for a while. */
  collect(): void {
    for (const [key, { table, lastUsed }] of this.entries) {
      if (this.gl.now - lastUsed <= KEEP_RENDERS) continue;
      this.gl.gl.deleteTexture(table.uTable.handle);
      this.entries.delete(key);
    }
  }

  dispose(): void {
    for (const { table } of this.entries.values()) this.gl.gl.deleteTexture(table.uTable.handle);
    this.entries.clear();
  }

  private find(key: object, make: () => Table): Table {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { table: make(), lastUsed: 0 };
      this.entries.set(key, entry);
    }
    entry.lastUsed = this.gl.now;
    return entry.table;
  }

  /** In rows, because a texture may not be as wide as the longest table. */
  private list(values: Float32Array<ArrayBuffer>, size: number): Table {
    const width = Math.min(size, TABLE_WIDTH);
    const height = Math.ceil(size / width);
    const texels = new Float32Array(width * height * 3);
    texels.set(values);
    const { gl } = this.gl;
    const uTable = this.create(gl.TEXTURE_2D, width, height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, width, height, 0, gl.RGB, gl.FLOAT, texels);
    return { uTable, uSize: size };
  }

  private cube(values: Float32Array<ArrayBuffer>, size: number): Table {
    const { gl } = this.gl;
    const uTable = this.create(gl.TEXTURE_3D, size, size);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, size, size, size, 0, gl.RGB, gl.FLOAT, values);
    return { uTable, uSize: size };
  }

  /** Not every graphics card filters 32-bit textures, and one that asks for it gives black. The shaders do it themselves. */
  private create(target: number, width: number, height: number): Tex {
    const { gl } = this.gl;
    const handle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(target, handle);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    return { handle, width, height, exact: true, mipmapped: false, minFilter: gl.NEAREST };
  }
}
