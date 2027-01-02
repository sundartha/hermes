import { AsyncLocalStorage } from "node:async_hooks";
import { makeChainMutex } from "../utils/eingang.ts";

const REENTRANCY_MARKER = Symbol("store-lock-active");

type Speichersperre = <Ergebnis>(fn: () => Ergebnis | Promise<Ergebnis>) => Promise<Ergebnis>;

export function macheSpeicherSperre(): Speichersperre {
  const runStoreExclusive = makeChainMutex();
  const storeLockContext = new AsyncLocalStorage<symbol>();
  return function withStoreLock<Ergebnis>(fn: () => Ergebnis | Promise<Ergebnis>): Promise<Ergebnis> {
    if (storeLockContext.getStore()) {
      throw new Error(
        "withStoreLock reentrant: ein withStoreLock-Body darf NIE erneut withStoreLock aufrufen " +
          "(Deadlock-Schutz). Verschachtelten Store-Lock aufloesen; kritischen Abschnitt kurz halten.",
      );
    }
    return runStoreExclusive(() => storeLockContext.run(REENTRANCY_MARKER, fn));
  };
}
