import { IconButton } from '../components/Button';
import { tip } from '../keys';
import type { Transport } from './transport';

/** Buttons that both monitors have. */
export function TransportButtons({ transport, playing, rate, disabled }: { transport: Transport; playing: boolean; rate: number; disabled?: boolean }) {
  return (
    <div className="transport" role="group" aria-label="Playback">
      <IconButton className="transport-cut" icon="previous-cut" label="Previous cut" tip={tip('previous-cut')} disabled={disabled} onClick={() => transport.cut(-1)} />
      <IconButton icon="step-back" label="One frame back" tip={tip('frame-back')} disabled={disabled} onClick={() => transport.frames(-1)} />
      <IconButton className="transport-play" icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'}
        tip={tip('play', playing ? 'Pause' : 'Play')} disabled={disabled} onClick={() => transport.toggle()} />
      <IconButton icon="step-forward" label="One frame forward" tip={tip('frame-forward')} disabled={disabled} onClick={() => transport.frames(1)} />
      <IconButton className="transport-cut" icon="next-cut" label="Next cut" tip={tip('next-cut')} disabled={disabled} onClick={() => transport.cut(1)} />
      <span className="transport-rate" aria-live="polite">{rate !== 0 && rate !== 1 ? `${rate < 0 ? '−' : ''}${Math.abs(rate)}×` : ''}</span>
    </div>
  );
}
