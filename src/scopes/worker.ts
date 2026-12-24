import { type Measurement, runScopeJob, type ScopeJob } from './job';

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<ScopeJob>) => void) | null;
  postMessage(message: Measurement, transfer: Transferable[]): void;
};

scope.onmessage = ({ data }) => {
  const result = runScopeJob(data);
  scope.postMessage(result, Object.values(result.traces).map((t) => t.pixels.buffer));
};
