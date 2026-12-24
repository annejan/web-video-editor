/** Asking for a microphone, and saying in plain words why there is none. */

export interface Microphone {
  id: string;
  name: string;
}

export interface MicrophoneChoice {
  /** Null: the one that the system uses. */
  deviceId: string | null;
  /** Echo cancellation, noise suppression and automatic gain, as the browser does them. */
  processing: boolean;
}

/** Its message can be shown as it is. */
export class MicrophoneError extends Error {
  override name = 'MicrophoneError';
}

const isNamed = (error: unknown, ...names: string[]): boolean => error instanceof Error && names.includes(error.name);

function explain(error: unknown): MicrophoneError {
  const says = (message: string) => new MicrophoneError(message, { cause: error });
  if (isNamed(error, 'NotAllowedError', 'SecurityError')) {
    return says('The browser was not allowed to use the microphone. Allow it with the icon in the address bar, and in the privacy settings of your computer, then try again.');
  }
  if (isNamed(error, 'NotFoundError')) return says('No microphone was found. Connect one and try again.');
  if (isNamed(error, 'NotReadableError', 'AbortError')) {
    return says('The microphone could not be started. Another program may be using it, or it was disconnected.');
  }
  return says(`The microphone could not be started. The browser reported: ${error instanceof Error ? error.message : String(error)}`);
}

/** Asks the user for permission when that is needed. Throws a MicrophoneError. */
export async function openMicrophone({ deviceId, processing }: MicrophoneChoice): Promise<MediaStreamTrack> {
  const { mediaDevices } = navigator;
  if (!mediaDevices?.getUserMedia) throw new MicrophoneError('This browser does not give web pages the use of a microphone.');
  const audio: MediaTrackConstraints = {
    echoCancellation: processing, noiseSuppression: processing, autoGainControl: processing, channelCount: 1,
    ...(deviceId === null ? {} : { deviceId: { exact: deviceId } }),
  };
  try {
    const stream = await mediaDevices.getUserMedia({ audio });
    return stream.getAudioTracks()[0]!;
  } catch (error) {
    if (deviceId !== null && isNamed(error, 'OverconstrainedError', 'NotFoundError')) {
      throw new MicrophoneError('The chosen microphone is not connected. Connect it, or choose another one.', { cause: error });
    }
    throw explain(error);
  }
}

/** For what happens after the microphone was opened. */
export const microphoneProblem = (error: unknown): string => (error instanceof MicrophoneError ? error : explain(error)).message;

/** Without permission the browser keeps the names to itself, and the list is empty. */
export async function listMicrophones(): Promise<Microphone[]> {
  const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? [];
  return devices
    .filter((d) => d.kind === 'audioinput' && d.deviceId !== '' && d.deviceId !== 'default' && d.deviceId !== 'communications' && d.label !== '')
    .map((d) => ({ id: d.deviceId, name: d.label }));
}
