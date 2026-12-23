import { useRef, useSyncExternalStore } from 'react';

/** A value outside React that components and plain code can watch. */
export class Value<T> {
  private listeners = new Set<() => void>();
  private current: T;

  constructor(initial: T) {
    this.current = initial;
  }

  get = (): T => this.current;

  set(next: T): void {
    if (Object.is(next, this.current)) return;
    this.current = next;
    for (const fn of [...this.listeners]) fn();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
}

/** Re-renders only when the selected part changes, by Object.is. */
export function useValue<T, S>(value: Value<T>, select: (v: T) => S): S {
  const latest = useRef(select);
  latest.current = select;
  const read = () => latest.current(value.get());
  return useSyncExternalStore(value.subscribe, read, read);
}
