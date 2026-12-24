import { Fragment } from 'react';
import { RELEASE, versionText } from '../../version';
import { OpenBundleDialog } from '../bundle/OpenBundleDialog';
import { SaveBundleDialog } from '../bundle/SaveBundleDialog';
import { Dialog } from '../components/Dialog';
import { closeDialog, type Question, ui, useUi } from '../components/ui-state';
import { Logo } from '../icons';
import { ProjectSettings } from '../inspector/ProjectSettings';
import { SHORTCUTS, type ShortcutGroup, showKeys } from '../keys';
import './dialogs.css';
import { DuckDialog } from './DuckDialog';
import { ExportDialog } from './ExportDialog';
import { ProjectsDialog } from './ProjectsDialog';

export function Dialogs() {
  const dialog = useUi((s) => s.dialog);
  const question = useUi((s) => s.question);
  const opening = useUi((s) => s.opening);
  if (opening) return <OpenBundleDialog opening={opening} />;
  if (question) return <QuestionDialog question={question} />;
  switch (dialog) {
    case 'export': return <ExportDialog />;
    case 'projects': return <ProjectsDialog />;
    case 'settings': return <SettingsDialog />;
    case 'shortcuts': return <ShortcutsDialog />;
    case 'duck': return <DuckDialog />;
    case 'bundle': return <SaveBundleDialog />;
    case 'about': return <AboutDialog />;
    default: return null;
  }
}

function QuestionDialog({ question }: { question: Question }) {
  const close = () => ui.set({ question: null });
  return (
    <Dialog title={question.title} onClose={close} footer={(
      <>
        <span className="foot-gap" />
        <button type="button" className="button" onClick={close}>Cancel</button>
        {question.answers.map((a) => <button key={a.label} type="button" className="button" onClick={() => { close(); a.run(); }}>{a.label}</button>)}
      </>
    )}
    >
      <p>{question.text}</p>
    </Dialog>
  );
}

function SettingsDialog() {
  return (
    <Dialog title="Project settings" onClose={closeDialog} footer={(
      <>
        <span className="hint">Changes are applied at once and can be undone.</span>
        <span className="foot-gap" />
        <button type="button" className="button button-primary" onClick={closeDialog}>Done</button>
      </>
    )}
    >
      <ProjectSettings />
    </Dialog>
  );
}

const GROUPS: ShortcutGroup[] = ['Playback', 'Marks and placing', 'Tools', 'Editing', 'View', 'Project'];

function ShortcutsDialog() {
  const all = Object.entries(SHORTCUTS);
  return (
    <Dialog title="Keyboard shortcuts" className="dialog-wide" onClose={closeDialog}>
      <div className="shortcuts">
        {GROUPS.map((group) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {all.filter(([, s]) => s.group === group).map(([id, s]) => (
                <div key={id}>
                  <dt>{s.label}</dt>
                  <dd>{s.keys.map((k, i) => <Fragment key={k}>{i > 0 && ' '}<kbd>{showKeys(k)}</kbd></Fragment>)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="hint">Playback keys and marks work on the monitor that you used last. Hold Alt while you drag a picture to switch snapping off.</p>
    </Dialog>
  );
}

const SOURCE = 'https://github.com/annejan/web-video-editor';

function AboutDialog() {
  return (
    <Dialog title="About" onClose={closeDialog}>
      <div className="about">
        <Logo size={44} />
        <div>
          <p><strong>vidr editor</strong></p>
          <p className="selectable">Version {versionText}</p>
          <p>A video editor with many tracks that runs entirely in your browser.</p>
          <p>Everything stays on this computer. Your files are not uploaded, there is no account, and nothing you do here is measured.</p>
          <p>Projects are saved in this browser as you work. The files themselves stay where they are.</p>
          <p>
            <a href={`${SOURCE}/blob/main/CHANGELOG.md`} target="_blank" rel="noreferrer">What is new</a>
            {' · '}
            <a href={`${SOURCE}/issues/new/choose`} target="_blank" rel="noreferrer">Report a problem</a>
            {' · '}
            <a href={RELEASE.commit ? `${SOURCE}/tree/${RELEASE.commit}` : SOURCE} target="_blank" rel="noreferrer">Source code</a>
            {' · '}
            <a href={`${import.meta.env.BASE_URL}licences.txt`} target="_blank" rel="noreferrer">Licences</a>
          </p>
        </div>
      </div>
    </Dialog>
  );
}
