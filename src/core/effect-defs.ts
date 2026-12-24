/** The one list of effects: the inspector builds its controls from it, the renderer and mixer implement it. */

export interface EffectParamDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
  /** Shown together under this name, folded away until one of them is used. */
  group?: string;
}

export interface EffectColorDef {
  key: string;
  label: string;
  default: string;
}

export interface EffectCurveDef {
  key: string;
  label: string;
}

export interface EffectDef {
  type: string;
  target: 'video' | 'audio';
  label: string;
  category: string;
  params: EffectParamDef[];
  colors: EffectColorDef[];
  /** Tone curves. A new effect has straight ones, which change nothing. */
  curves?: EffectCurveDef[];
  /** The effect works with a look-up table. */
  lut?: boolean;
}

const p = (
  key: string, label: string, min: number, max: number, step: number, def: number, unit?: string,
): EffectParamDef => ({ key, label, min, max, step, default: def, ...(unit ? { unit } : {}) });

const video = (type: string, label: string, category: string, params: EffectParamDef[], colors: EffectColorDef[] = []): EffectDef =>
  ({ type, target: 'video', label, category, params, colors });
/** One parameter for each colour channel, `lift` giving `liftRed` and so on. */
const perChannel = (key: string, label: string, ...range: [min: number, max: number, step: number, def: number]): EffectParamDef[] =>
  ['Red', 'Green', 'Blue'].map((colour) => ({ ...p(key + colour, `${label} ${colour.toLowerCase()}`, ...range), group: 'Red, green and blue' }));
const audio = (type: string, label: string, category: string, params: EffectParamDef[]): EffectDef =>
  ({ type, target: 'audio', label, category, params, colors: [] });

export const EFFECT_DEFS: readonly EffectDef[] = [
  video('color', 'Colour correction', 'Colour', [
    p('exposure', 'Exposure', -3, 3, 0.01, 0, 'EV'),
    p('contrast', 'Contrast', 0, 3, 0.01, 1),
    p('saturation', 'Saturation', 0, 3, 0.01, 1),
    p('temperature', 'Temperature', -1, 1, 0.01, 0),
    p('tint', 'Tint', -1, 1, 0.01, 0),
    p('hue', 'Hue', -180, 180, 1, 0, '°'),
  ]),
  video('lift-gamma-gain', 'Lift / gamma / gain', 'Colour', [
    p('lift', 'Lift', -0.5, 0.5, 0.005, 0),
    p('gamma', 'Gamma', 0.2, 4, 0.01, 1),
    p('gain', 'Gain', 0, 3, 0.01, 1),
    ...perChannel('lift', 'Lift', -0.5, 0.5, 0.005, 0),
    ...perChannel('gamma', 'Gamma', 0.2, 4, 0.01, 1),
    ...perChannel('gain', 'Gain', 0, 3, 0.01, 1),
  ]),
  {
    ...video('curves', 'Curves', 'Colour', []),
    curves: [
      { key: 'master', label: 'Master' }, { key: 'red', label: 'Red' }, { key: 'green', label: 'Green' }, { key: 'blue', label: 'Blue' },
    ],
  },
  { ...video('lut', 'Look-up table (LUT)', 'Colour', [p('strength', 'Strength', 0, 1, 0.01, 1)]), lut: true },
  video('grayscale', 'Greyscale', 'Colour', [p('amount', 'Amount', 0, 1, 0.01, 1)]),
  video('sepia', 'Sepia', 'Colour', [p('amount', 'Amount', 0, 1, 0.01, 1)]),
  video('invert', 'Invert', 'Colour', [p('amount', 'Amount', 0, 1, 0.01, 1)]),
  video('blur', 'Gaussian blur', 'Blur and sharpen', [p('radius', 'Radius', 0, 100, 0.5, 10, 'px')]),
  video('sharpen', 'Sharpen', 'Blur and sharpen', [p('amount', 'Amount', 0, 4, 0.01, 0.6)]),
  video('chroma-key', 'Chroma key', 'Keying', [
    // Shares of the way from the key colour to grey, so that they suit a dull green screen as well as a bright one.
    p('similarity', 'Similarity', 0, 1, 0.005, 0.4),
    p('smoothness', 'Smoothness', 0, 1, 0.005, 0.15),
    p('spill', 'Spill removal', 0, 1, 0.01, 0.5),
  ], [{ key: 'key', label: 'Key colour', default: '#00ff00' }]),
  video('crop', 'Crop', 'Shape', [
    p('left', 'Left', 0, 100, 0.1, 0, '%'),
    p('right', 'Right', 0, 100, 0.1, 0, '%'),
    p('top', 'Top', 0, 100, 0.1, 0, '%'),
    p('bottom', 'Bottom', 0, 100, 0.1, 0, '%'),
    p('feather', 'Feather', 0, 50, 0.1, 0, '%'),
  ]),
  video('mirror', 'Mirror', 'Shape', [
    p('horizontal', 'Horizontal', 0, 1, 1, 1),
    p('vertical', 'Vertical', 0, 1, 1, 0),
  ]),
  video('vignette', 'Vignette', 'Stylise', [
    p('amount', 'Amount', 0, 1, 0.01, 0.6),
    p('size', 'Size', 0, 1, 0.01, 0.5),
    p('softness', 'Softness', 0.01, 1, 0.01, 0.5),
  ]),
  video('pixelate', 'Pixelate', 'Stylise', [p('size', 'Block size', 1, 200, 1, 16, 'px')]),
  video('grain', 'Film grain', 'Stylise', [p('amount', 'Amount', 0, 1, 0.01, 0.2)]),

  audio('eq', 'Three-band equaliser', 'Tone', [
    p('low', 'Low', -24, 24, 0.5, 0, 'dB'),
    p('mid', 'Mid', -24, 24, 0.5, 0, 'dB'),
    p('high', 'High', -24, 24, 0.5, 0, 'dB'),
  ]),
  audio('highpass', 'High-pass filter', 'Tone', [p('frequency', 'Frequency', 20, 2000, 1, 80, 'Hz')]),
  audio('lowpass', 'Low-pass filter', 'Tone', [p('frequency', 'Frequency', 200, 20000, 10, 12000, 'Hz')]),
  audio('compressor', 'Compressor', 'Dynamics', [
    p('threshold', 'Threshold', -60, 0, 0.5, -24, 'dB'),
    p('ratio', 'Ratio', 1, 20, 0.1, 4),
    p('attack', 'Attack', 0, 200, 1, 5, 'ms'),
    p('release', 'Release', 10, 1000, 5, 200, 'ms'),
    p('makeup', 'Make-up gain', 0, 24, 0.5, 0, 'dB'),
  ]),
];

export const effectDef = (type: string): EffectDef | undefined => EFFECT_DEFS.find((d) => d.type === type);
