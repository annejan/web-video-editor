import { describe, expect, it, vi } from 'vitest';
import { ops } from '../../src/core/ops';
import { createStore } from '../../src/core/store';
import type { Project } from '../../src/core/types';
import { clipAt, newProject, put } from './helpers';

const name = (value: string) => (p: Project) => ops.rename(p, value);

describe('store', () => {
  it('undoes and redoes with labels', () => {
    const store = createStore();
    const start = store.getState().project;
    store.edit('One', name('1'));
    store.edit('Two', name('2'));
    expect(store.getState()).toMatchObject({ canUndo: true, canRedo: false, undoLabel: 'Two', redoLabel: null });
    store.undo();
    expect(store.getState()).toMatchObject({ undoLabel: 'One', redoLabel: 'Two', project: { name: '1' } });
    store.undo();
    store.undo();
    expect(store.getState().project).toBe(start);
    expect(store.getState()).toMatchObject({ canUndo: false, undoLabel: null, redoLabel: 'One' });
    store.redo();
    store.redo();
    store.redo();
    expect(store.getState()).toMatchObject({ canRedo: false, project: { name: '2' } });
    store.undo();
    store.edit('Three', name('3'));
    expect(store.getState()).toMatchObject({ canRedo: false, undoLabel: 'Three' });
  });

  it('makes no step and no noise when nothing changes', () => {
    const store = createStore();
    const heard = vi.fn();
    store.subscribe(heard);
    const before = store.getState();
    store.edit('Nothing', (p) => p);
    store.set({ playhead: 0, clipMonitor: { assetId: null, in: null, out: null }, selection: [], tool: undefined });
    store.undo();
    expect(store.getState()).toBe(before);
    expect(heard).not.toHaveBeenCalled();
  });

  it('joins edits with one key until something else happens', () => {
    const store = createStore();
    const steps = () => {
      let n = 0;
      while (store.getState().canUndo) {
        store.undo();
        n++;
      }
      return n;
    };
    store.edit('Drag', name('a'), 'k');
    store.edit('Drag', name('b'), 'k');
    expect(steps()).toBe(1);
    store.edit('Drag', name('a'), 'k');
    store.endCoalesce();
    store.edit('Drag', name('b'), 'k');
    store.edit('Other', name('c'));
    store.edit('Drag', name('d'), 'k');
    store.edit('Drag', name('e'), 'other');
    expect(steps()).toBe(5);
    store.edit('Drag', name('a'), 'k');
    store.undo();
    store.redo();
    store.edit('Drag', name('b'), 'k');
    expect(steps()).toBe(2);
  });

  it('drops a joined step that ends where it began', () => {
    const store = createStore();
    const start = store.getState().project;
    store.edit('Drag', name('a'), 'k');
    store.edit('Drag', () => start, 'k');
    expect(store.getState()).toMatchObject({ canUndo: false, project: start });
    store.edit('Drag', name('b'), 'k');
    store.undo();
    expect(store.getState().project).toBe(start);
  });

  it('remembers 200 steps', () => {
    const store = createStore();
    for (let i = 1; i <= 250; i++) store.edit('Step', name(String(i)));
    let n = 0;
    while (store.getState().canUndo) {
      store.undo();
      n++;
    }
    expect(n).toBe(200);
    expect(store.getState().project.name).toBe('50');
  });

  it('keeps only existing clips selected', () => {
    const store = createStore(put(newProject(), 'film', 'V1', 0, 50));
    const v = clipAt(store.getState().project, 'V1').id;
    const a = clipAt(store.getState().project, 'A1').id;
    store.set({ selection: [v, a, v] });
    const { selection } = store.getState();
    expect(selection).toEqual([v, a]);
    store.edit('Rename', name('x'));
    expect(store.getState().selection).toBe(selection);
    store.edit('Delete', (p) => ops.deleteClips(p, { ids: [v] }));
    expect(store.getState().selection).toEqual([]);
    store.edit('Place', (p) => put(p, 'silent', 'V1', 0, 10));
    store.set({ selection: [clipAt(store.getState().project, 'V1').id] });
    store.undo();
    expect(store.getState().selection).toEqual([]);
  });

  it('keeps the playhead usable, and at its time when the rate changes', () => {
    const store = createStore();
    store.set({ playhead: -5 });
    expect(store.getState().playhead).toBe(0);
    store.set({ playhead: 25.4 });
    store.set({ playhead: NaN });
    expect(store.getState().playhead).toBe(25);
    store.edit('Rate', (p) => ops.setSettings(p, { fps: { num: 50, den: 1 } }));
    expect(store.getState().playhead).toBe(50);
    store.undo();
    expect(store.getState().playhead).toBe(25);
  });

  it('closes the clip monitor when its asset goes', () => {
    const store = createStore(newProject());
    store.set({ clipMonitor: { assetId: 'film', in: 1, out: 2 } });
    store.edit('Remove', (p) => ops.removeAsset(p, 'film'));
    expect(store.getState().clipMonitor).toEqual({ assetId: null, in: null, out: null });
  });

  it('starts afresh with another project', () => {
    const store = createStore();
    store.edit('One', name('1'));
    store.set({ playhead: 10, zoom: 9 });
    const other = ops.createProject();
    store.load(other);
    expect(store.getState()).toMatchObject({ project: other, playhead: 0, zoom: 9, canUndo: false, undoLabel: null });
  });

  it('stops telling who left', () => {
    const store = createStore();
    const heard = vi.fn();
    const leave = store.subscribe(heard);
    store.edit('One', name('1'));
    leave();
    store.edit('Two', name('2'));
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
