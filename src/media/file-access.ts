/** The parts of the File System Access API that TypeScript's DOM library does not describe. Chromium only. */

interface PermissionDescriptorFs {
  mode: 'read' | 'readwrite';
}

interface HandlePermissions {
  queryPermission?(descriptor: PermissionDescriptorFs): Promise<PermissionState>;
  requestPermission?(descriptor: PermissionDescriptorFs): Promise<PermissionState>;
}

interface PickerOptions {
  multiple?: boolean;
  id?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}

type OpenFilePicker = (options?: PickerOptions) => Promise<FileSystemFileHandle[]>;

export const openFilePicker = (): OpenFilePicker | null => {
  const fn = (globalThis as { showOpenFilePicker?: OpenFilePicker }).showOpenFilePicker;
  return typeof fn === 'function' ? fn.bind(globalThis) : null;
};

export const queryRead = async (handle: FileSystemFileHandle): Promise<PermissionState> =>
  (await (handle as HandlePermissions).queryPermission?.({ mode: 'read' })) ?? 'granted';

export const requestRead = async (handle: FileSystemFileHandle): Promise<PermissionState> =>
  (await (handle as HandlePermissions).requestPermission?.({ mode: 'read' })) ?? 'granted';

export const handleFromItem = (item: DataTransferItem): Promise<FileSystemHandle | null> | null => {
  const source = item as { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> };
  return source.getAsFileSystemHandle?.() ?? null;
};
