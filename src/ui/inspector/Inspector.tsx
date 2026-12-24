import { sourceRange } from '../../core/ops';
import { store } from '../../core/store';
import type { Clip } from '../../core/types';
import { useSelectedGroup } from '../components/clips';
import { useUi } from '../components/ui-state';
import { Icon } from '../icons';
import { linkSelection, SHORTCUT_ACTIONS, unlinkSelection } from '../menu/actions';
import { soundsOf } from '../normalise';
import { selectedSubtitle, subtitlesOf } from '../subtitles/actions';
import { SubtitleInspector, SubtitleLook, useOnlySubtitles } from '../subtitles/SubtitleInspector';
import { useEditor } from '../useEditor';
import { CommonFields, PictureFields, SoundFields, TransitionFields } from './ClipFields';
import { EffectStack } from './EffectStack';
import './inspector.css';
import { Normalise } from './Normalise';
import { ProjectSettings } from './ProjectSettings';
import { Section } from './Section';
import { TitleEditor } from './TitleEditor';

const KINDS: Record<Clip['kind'], string> = { media: 'Clip', title: 'Title', color: 'Colour' };
const titleOf = (clip: Clip) => (clip.kind === 'media' && clip.frozen ? 'Freeze frame' : KINDS[clip.kind]);

export function Inspector() {
  const group = useSelectedGroup();
  const count = useEditor((s) => s.selection.length);
  const clip = (group?.video ?? group?.audio)?.clip;
  const subtitle = useEditor(selectedSubtitle);
  return (
    <section className="pane inspector" aria-label="Properties">
      <header className="pane-head">
        <h2>Properties</h2>
        <span className="pane-title">{clip ? titleOf(clip) : subtitle ? 'Subtitle' : count ? '' : 'Project'}</span>
      </header>
      <div className="inspector-body" key={clip?.id ?? subtitle?.id ?? 'none'}>
        {clip ? <ClipInspector /> : subtitle ? <SubtitleInspector subtitle={subtitle} /> : count ? <Several count={count} /> : (
          <>
            <Section id="project" title="Project"><ProjectSettings /></Section>
            <SubtitleLook />
          </>
        )}
      </div>
    </section>
  );
}

function ClipInspector() {
  const group = useSelectedGroup();
  const titleWanted = useUi((s) => s.titleToEdit !== null);
  if (!group) return null;
  const { video, audio } = group;
  const clip = (video ?? audio)!.clip;
  const locked = !!(video?.track.locked || audio?.track.locked);
  return (
    <>
      {locked && <p className="locked-note"><Icon name="lock" size={14} /> The track is locked. Unlock it to make changes.</p>}
      <fieldset disabled={locked}>
        {video?.clip.kind === 'title' && <Section id="title" title="Title" wanted={titleWanted}><TitleEditor clip={video.clip} /></Section>}
        <Section id="clip" title="Clip">
          <CommonFields group={group} />
          {clip.kind === 'media' && <SourceButton clip={clip} />}
        </Section>
        {video && <Section id="picture" title="Picture"><PictureFields clip={video.clip} /></Section>}
        {audio && <Section id="sound" title="Sound"><SoundFields clip={audio.clip} /></Section>}
        <Section id="transition" title="Transition"><TransitionFields group={group} /></Section>
        {video && <EffectStack clip={video.clip} target="video" />}
        {audio && <EffectStack clip={audio.clip} target="audio" />}
      </fieldset>
    </>
  );
}

function SourceButton({ clip }: { clip: Extract<Clip, { kind: 'media' }> }) {
  const fps = useEditor((s) => s.project.settings.fps);
  const asset = useEditor((s) => s.project.assets[clip.assetId]);
  if (!asset || asset.kind === 'image') return null;
  const { from, to } = sourceRange(clip, fps);
  // Of a freeze frame only the place is marked.
  const marks = { in: from, out: clip.frozen ? null : Math.min(asset.duration, to) };
  return (
    <div className="row">
      <span className="row-label" />
      <div className="row-control">
        <button type="button" className="button button-small" title="Opens the file in the clip monitor with this part marked"
          onClick={() => store.set({ activeMonitor: 'clip', clipMonitor: { assetId: asset.id, ...marks } })}
        >
          Show source
        </button>
      </div>
    </div>
  );
}

/** "2 clips selected", "2 clips and 1 subtitle selected" */
function useCounted(count: number): string {
  const subtitles = useEditor((s) => {
    const chosen = new Set(s.selection);
    return subtitlesOf(s).reduce((n, item) => n + (chosen.has(item.id) ? 1 : 0), 0);
  });
  const parts = [[count - subtitles, 'clip'], [subtitles, 'subtitle']] as const;
  return `${parts.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`).join(' and ')} selected`;
}

function Several({ count }: { count: number }) {
  const selection = useEditor((s) => s.selection);
  const sounds = useEditor((s) => soundsOf(s.project, s.selection).length);
  const counted = useCounted(count);
  if (useOnlySubtitles()) {
    return (
      <>
        <div className="several">
          <p>{counted}</p>
          <div className="several-buttons"><button type="button" className="button" onClick={SHORTCUT_ACTIONS.delete}>Delete</button></div>
        </div>
        <SubtitleLook />
      </>
    );
  }
  return (
    <div className="several">
      <p>{counted}</p>
      <div className="several-buttons">
        <button type="button" className="button" onClick={linkSelection} title="Linked clips move and trim together">Link</button>
        <button type="button" className="button" onClick={unlinkSelection}>Unlink</button>
        <button type="button" className="button" onClick={SHORTCUT_ACTIONS.delete}>Delete</button>
      </div>
      {sounds > 0 && <div className="several-sound"><Normalise ids={selection} /></div>}
    </div>
  );
}
