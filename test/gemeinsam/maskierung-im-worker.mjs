import { once } from "node:events";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

import { maskRestrictedText } from "../../src/sperrdaten/restricted-data.ts";

export async function maskiereAbbrechbar(t, text) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { text } });
  t.after(() => worker.terminate());
  const [maskiert] = await once(worker, "message", { signal: t.signal });
  return maskiert;
}

if (!isMainThread && workerData?.text !== undefined) parentPort.postMessage(maskRestrictedText(workerData.text));
