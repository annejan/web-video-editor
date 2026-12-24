import { recoveryLength } from './time-map';
import { transientMargin } from './transients';

/** Seconds that a frame covers, about: long enough for low notes, short enough for speech. */
const FRAME_SECONDS = 0.043;
/** Frames that cover each sample. */
const OVERLAP = 4;
/**
 * Seconds of output in a block. Longer blocks put notes less far out of tune (see land), but take longer to
 * prepare after a jump in the timeline.
 */
const BLOCK_SECONDS = 3.5;

/**
 * How stretched sound is cut into frames and blocks. Positions in the source are samples at the output's rate, counted
 * from the start of the file; output positions are those divided by the speed.
 */
export class StretchLayout {
  /** Output samples in a block. */
  readonly blockLength: number;
  protected readonly size: number;
  protected readonly hop: number;
  protected readonly recovery: number;
  /** Least number of source samples between two protected attacks. */
  protected readonly spacing: number;
  /** Output samples outside a block whose attacks can matter to it. */
  protected readonly reach: number;
  private readonly margin: number;

  constructor(protected readonly rate: number, protected readonly speed: number) {
    const size = 2 ** Math.round(Math.log2(rate * FRAME_SECONDS));
    this.size = size;
    this.hop = size / OVERLAP;
    this.blockLength = Math.round((BLOCK_SECONDS * rate) / this.hop) * this.hop;
    this.recovery = recoveryLength(size / 2, speed);
    this.spacing = Math.ceil(1.5 * size * Math.max(1, speed));
    this.reach = 2 * this.recovery + 2 * size + 2 * this.hop;
    this.margin = Math.ceil(this.reach * speed) + 2 * size + transientMargin(rate, this.spacing);
  }

  /** The stretch of source, from and up to, that a block is made from. */
  sourceRange(block: number): { from: number; to: number } {
    const { blockLength, speed, margin } = this;
    return {
      from: Math.floor(block * blockLength * speed) - margin,
      to: Math.ceil((block + 1) * blockLength * speed) + margin,
    };
  }
}
