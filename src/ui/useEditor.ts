import { useRef, useSyncExternalStore } from 'react';
import type { EditorState } from '../core/contracts';
import { store } from '../core/store';

/**
 * Subscribes a component to a part of the editor state. It renders again only when the selected value
 * changes, so a selector over the playhead that gives the same answer costs no render during playback.
 */
export function useEditor<T>(selector: (state: EditorState) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const cache = useRef<{ value: T } | null>(null);
  const getSnapshot = (): T => {
    const value = selector(store.getState());
    if (cache.current && isEqual(cache.current.value, value)) return cache.current.value;
    cache.current = { value };
    return value;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot);
}

/** For selectors that build an array or a flat object. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((k) => Object.is(left[k], right[k]));
}
