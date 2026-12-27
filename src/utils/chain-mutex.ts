type Hintereinander = <Ergebnis>(fn: () => Ergebnis | Promise<Ergebnis>) => Promise<Ergebnis>;

type HintereinanderJeSchluessel = <Ergebnis>(key: unknown, fn: () => Ergebnis | Promise<Ergebnis>) => Promise<Ergebnis>;

interface Eintrag {
  runExclusive: Hintereinander;
  inFlight: number;
}

export function makeChainMutex(): Hintereinander;
export function makeChainMutex(): (fn: () => unknown) => Promise<unknown> {
  let chain: Promise<unknown> = Promise.resolve();
  return function runExclusive(fn: () => unknown): Promise<unknown> {
    const run = (): unknown => fn();
    chain = chain.then(run, run);
    return chain;
  };
}

export function makeKeyedChainMutex(): HintereinanderJeSchluessel;
export function makeKeyedChainMutex(): (key: unknown, fn: () => unknown) => Promise<unknown> {
  const chainsByKey = new Map<unknown, Eintrag>();
  return function runExclusiveForKey(key: unknown, fn: () => unknown): Promise<unknown> {
    let entry = chainsByKey.get(key);
    if (!entry) {
      entry = { runExclusive: makeChainMutex(), inFlight: 0 };
      chainsByKey.set(key, entry);
    }
    entry.inFlight += 1;
    const release = (): void => {
      entry.inFlight -= 1;
      if (entry.inFlight === 0) chainsByKey.delete(key);
    };
    return entry.runExclusive(fn).then(
      (value) => {
        release();
        return value;
      },
      (err: unknown) => {
        release();
        throw err;
      },
    );
  };
}
