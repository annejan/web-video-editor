import { useEffect, useState } from 'react';
import type { Id } from '../../core/types';
import { deleteProject, listProjects, openProject } from '../../persist';
import { pruneMedia } from '../bin/forget';
import { IconButton } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { attempt, closeDialog, toastError } from '../components/ui-state';
import { newProject, openFromFile, openStored } from '../menu/project-files';
import { useEditor } from '../useEditor';

type Stored = Awaited<ReturnType<typeof listProjects>>[number];

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ProjectsDialog() {
  const current = useEditor((s) => s.project.id);
  const [projects, setProjects] = useState<Stored[] | null>(null);
  /** Deleting cannot be undone, so it takes a second click. */
  const [doomed, setDoomed] = useState<Id | null>(null);

  useEffect(() => {
    let live = true;
    listProjects().then((list) => { if (live) setProjects(list); }).catch((error: unknown) => {
      if (live) setProjects([]);
      toastError('The list of projects could not be read.', error);
    });
    return () => { live = false; };
  }, []);

  const remove = (id: Id) => attempt('The project could not be deleted.', async () => {
    const assets = Object.keys((await openProject(id).catch(() => null))?.assets ?? {});
    await deleteProject(id);
    setDoomed(null);
    setProjects((list) => list?.filter((p) => p.id !== id) ?? null);
    await pruneMedia(assets);
  });

  return (
    <Dialog title="Projects on this computer" onClose={closeDialog} footer={(
      <>
        <button type="button" className="button" onClick={() => { closeDialog(); openFromFile(); }}>Open from file…</button>
        <span className="foot-gap" />
        <button type="button" className="button" onClick={() => { closeDialog(); newProject(); }}>New project</button>
      </>
    )}
    >
      {projects === null && <p className="hint">Reading…</p>}
      {projects?.length === 0 && <p className="hint">There are no stored projects yet.</p>}
      <ul className="project-list">
        {projects?.map((p) => (
          <li key={p.id}>
            <button type="button" className="project-open" disabled={p.id === current || p.busy} onClick={() => { closeDialog(); openStored(p.id); }}>
              <span>{p.name}</span>
              <small>{p.id === current ? 'Open now' : p.busy ? 'Open in another tab' : when.format(p.modified)}</small>
            </button>
            {doomed === p.id ? (
              <button type="button" className="button button-danger" autoFocus onBlur={() => setDoomed(null)} onClick={() => remove(p.id)}>Delete for good</button>
            ) : (
              <IconButton icon="bin" label={`Delete ${p.name}`} disabled={p.id === current || p.busy} onClick={() => setDoomed(p.id)} />
            )}
          </li>
        ))}
      </ul>
      <p className="hint" role="status">
        {doomed ? 'Voice-overs that were recorded in this project are deleted with it. Open it and choose Save with all files in the Project menu to keep them.'
          : 'Projects are kept in this browser. Clearing the browser’s data removes them: choose Save with all files in the Project menu for safekeeping.'}
      </p>
    </Dialog>
  );
}
