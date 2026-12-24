import { useEffect, useRef } from 'react';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { TitleClip, TitleStyle } from '../../core/types';
import { ui, useUi } from '../components/ui-state';
import { Lettering } from './Lettering';

export function TitleEditor({ clip }: { clip: TitleClip }) {
  const { title } = clip;
  const patch = (change: Partial<TitleStyle>, coalesce = false) => store.edit(
    'Edit title',
    (p) => ops.updateClip(p, clip.id, (c) => (c.kind === 'title' ? { ...c, title: { ...c.title, ...change } } : c)),
    coalesce ? `title:${clip.id}:${Object.keys(change).join()}` : undefined,
  );
  const done = () => store.endCoalesce();

  const text = useRef<HTMLTextAreaElement>(null);
  const textAtFocus = useRef(title.text);
  const wanted = useUi((s) => s.titleToEdit === clip.id);
  useEffect(() => {
    if (!wanted) return;
    text.current?.focus();
    text.current?.select();
    ui.set({ titleToEdit: null });
  }, [wanted]);

  return (
    <>
      <textarea
        ref={text}
        className="title-text" aria-label="Text" dir="auto" value={title.text} rows={Math.min(8, Math.max(2, title.text.split('\n').length))}
        placeholder="Type the title" onChange={(e) => patch({ text: e.currentTarget.value }, true)} onBlur={done} onFocus={() => { textAtFocus.current = title.text; }}
        onKeyDown={(e) => {
          // The field undoes the typing. Before that there is only the title itself, which has just been added perhaps.
          if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z' || title.text !== textAtFocus.current) return;
          e.preventDefault();
          store.undo();
        }}
      />
      <Lettering look={title} onChange={patch} onDone={done} />
    </>
  );
}
