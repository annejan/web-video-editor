/** Leaves the field that is being typed in, so that it takes over its value before something else changes. */
export function leaveField(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}
