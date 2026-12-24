/** What delivery-file.ts and its worker say to each other. Each order is answered before the next one is sent. */

export type FileOrder =
  | { type: 'open'; folder: string; name: string }
  | { type: 'write'; data: Uint8Array<ArrayBuffer>; at: number }
  | { type: 'resize'; size: number }
  | { type: 'close' };

/** `full`: the disk is full, or the browser does not allow more. */
export type FileReply = { type: 'done' } | { type: 'failed'; full: boolean; message: string };
