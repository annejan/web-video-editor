import { memo } from 'react';
import type { CSSProperties } from 'react';
import { formatTimecode } from '../../core/time';
import type { Clip, Rational, TransitionType, TrackKind } from '../../core/types';
import { Icon } from '../icons';

/** Below these widths a clip leaves out what could not be read or grabbed anyway. */
const WITH_HANDLES = 14;
const WITH_LABEL = 30;

const TRANSITION_NAMES: Record<TransitionType, string> = {
  crossfade: 'Crossfade', 'dip-to-black': 'Dip to black', 'wipe-left': 'Wipe', 'wipe-right': 'Wipe', 'wipe-up': 'Wipe',
  'wipe-down': 'Wipe', 'slide-left': 'Slide', 'slide-right': 'Slide', circle: 'Circle', zoom: 'Zoom',
};

export interface ClipViewProps {
  clip: Clip;
  kind: TrackKind;
  trackName: string;
  locked: boolean;
  /** Drawn part, pixels from the strip's origin. */
  left: number;
  width: number;
  /** Pixels of the clip that lie before the drawn part. */
  cut: number;
  /** Whole width of the clip. */
  full: number;
  height: number;
  zoom: number;
  fps: Rational;
  /** Too narrow for anything but its colour. */
  plain: boolean;
  /** Its picture or waveform is on the canvas under it. */
  media: boolean;
  selected: boolean;
  ghost: boolean;
  offline: boolean;
  focusable: boolean;
}

function describe({ clip, trackName, fps, offline, selected }: ClipViewProps): string {
  const what = clip.kind === 'title' ? 'Title ' : clip.kind === 'color' ? 'Colour ' : '';
  return `${what}${clip.name}, track ${trackName}, starts at ${formatTimecode(clip.start, fps)}, length ${formatTimecode(clip.duration, fps)}`
    + `${clip.kind === 'media' && clip.reversed ? ', reversed' : ''}${clip.kind === 'media' && clip.frozen ? ', freeze frame' : ''}`
    + `${offline ? ', file missing' : ''}${selected ? ', selected' : ''}`;
}

export const ClipView = memo(function ClipView(props: ClipViewProps) {
  const { clip, kind, locked, left, width, cut, full, height, zoom, plain, media, selected, ghost, offline, focusable } = props;
  const type = clip.kind === 'media' ? kind : clip.kind;
  const handles = full >= WITH_HANDLES && !locked;
  const drawn = height - 2;
  const labelled = full >= WITH_LABEL;
  const transition = clip.transitionIn;
  const style: CSSProperties = { left, width };
  if (clip.kind === 'color') style.backgroundColor = clip.color;

  return (
    <div
      className={`tl-clip tl-clip--${type}${selected ? ' is-selected' : ''}${ghost ? ' is-ghost' : ''}${offline ? ' is-offline' : ''}${media ? ' has-media' : ''}${plain ? (full > 2 ? ' is-plain is-edged' : ' is-plain') : ''}`}
      style={style} data-testid={`clip-${clip.id}`} data-clip-id={clip.id}
      role="button" aria-pressed={selected} aria-label={describe(props)} tabIndex={focusable ? 0 : -1}
    >
      {!plain && (clip.fadeIn > 0 || clip.fadeOut > 0) && (
        <Fades width={width} height={drawn} cut={cut} full={full} fadeIn={clip.fadeIn * zoom} fadeOut={clip.fadeOut * zoom} />
      )}
      {!plain && transition && (
        <TransitionWedge label={TRANSITION_NAMES[transition.type]} left={-cut} width={transition.duration * zoom} grab={handles} />
      )}
      {labelled && (
        <div className="tl-clip-label" data-clip-left={left} data-clip-width={width}>
          <span className="tl-clip-name">{clip.kind === 'title' ? clip.title.text.replace(/\s+/g, ' ').trim() || clip.name : clip.name}</span>
          {offline && <span className="tl-badge tl-badge--warn">offline</span>}
          {clip.kind === 'media' && clip.reversed && <span className="tl-badge tl-badge--icon" title="Plays backwards"><Icon name="backwards" size={11} /></span>}
          {clip.kind === 'media' && clip.frozen && <span className="tl-badge tl-badge--icon" title="Freeze frame"><Icon name="freeze" size={11} /></span>}
          {clip.kind === 'media' && clip.speed !== 1 && <span className="tl-badge">{Math.round(clip.speed * 100)}%</span>}
          {clip.effects.length > 0 && <span className="tl-badge" title={`${clip.effects.length} effects`}>fx{clip.effects.length > 1 ? ` ${clip.effects.length}` : ''}</span>}
        </div>
      )}
      {!plain && (selected || ghost) && <i className="tl-clip-outline" />}
      {handles && (
        <>
          {cut === 0 && <i className="tl-trim tl-trim--start" data-part="trim-start" />}
          {cut + width >= full && <i className="tl-trim tl-trim--end" data-part="trim-end" />}
          {full >= WITH_LABEL && (
            <>
              <i className="tl-fade-handle" data-part="fade-in" style={{ left: clip.fadeIn * zoom - cut }} />
              <i className="tl-fade-handle" data-part="fade-out" style={{ left: full - clip.fadeOut * zoom - cut }} />
            </>
          )}
        </>
      )}
    </div>
  );
});

interface FadeProps {
  width: number;
  height: number;
  cut: number;
  full: number;
  fadeIn: number;
  fadeOut: number;
}

/** What the fade takes away is dark, under the line that the level follows. */
function Fades({ width, height, cut, full, fadeIn, fadeOut }: FadeProps) {
  const a = -cut;
  const b = full - cut;
  return (
    <svg className="tl-fades" width={width} height={height} aria-hidden="true">
      {fadeIn > 0 && <path d={`M${a} 0H${a + fadeIn}L${a} ${height}z`} />}
      {fadeOut > 0 && <path d={`M${b} 0H${b - fadeOut}L${b} ${height}z`} />}
      {fadeIn > 0 && <line x1={a} y1={height} x2={a + fadeIn} y2={0} />}
      {fadeOut > 0 && <line x1={b - fadeOut} y1={0} x2={b} y2={height} />}
    </svg>
  );
}

function TransitionWedge({ label, left, width, grab }: { label: string; left: number; width: number; grab: boolean }) {
  return (
    <div className="tl-transition" style={{ left, width }} title={label}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 0H100L0 100z" />
        <line x1="0" y1="100" x2="100" y2="0" vectorEffect="non-scaling-stroke" />
      </svg>
      {width > 64 && <span>{label}</span>}
      {grab && <i className="tl-transition-edge" data-part="transition" />}
    </div>
  );
}
