/** What this browser lacks to run the editor, in plain words. Empty when it can run. */
export function missingFeatures(): string[] {
  const missing: string[] = [];
  if (!window.isSecureContext) missing.push('a secure address (https)');
  if (typeof VideoDecoder === 'undefined' || typeof AudioDecoder === 'undefined') missing.push('WebCodecs, to read video and sound');
  if (!hasWebGl2()) missing.push('WebGL 2, to draw the picture');
  if (typeof AudioContext === 'undefined') missing.push('Web Audio, to play sound');
  if (typeof HTMLDialogElement === 'undefined') missing.push('dialog windows');
  return missing;
}

function hasWebGl2(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    // Browsers allow only a few of these at a time.
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return gl !== null;
  } catch {
    return false;
  }
}
