// The export's pitch correction, off the main thread (exportMix.ts `correctInWorker`): it runs
// `correctPitchSteps` on the summed mix it is handed, says how far it is after each block, and
// hands the corrected channels back. Cancelling terminates it.

import { correctPitchSteps, type PitchJob, type PitchWorkerMessage } from "./pitchCorrect";

const post = (message: PitchWorkerMessage, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage: (m: PitchWorkerMessage, t: Transferable[]) => void }).postMessage(message, transfer);

post({ ready: true });
self.onmessage = (e: MessageEvent<PitchJob>) => {
  try {
    const steps = correctPitchSteps(e.data);
    for (let r = steps.next(); ; r = steps.next()) {
      if (r.done) {
        post({ done: r.value }, r.value.map((c) => c.buffer));
        return;
      }
      post({ progress: r.value });
    }
  } catch (err) {
    post({ failed: err instanceof Error ? err.message : String(err) });
  }
};
