function makeTimeSkippable() {
  const MS_PER_SECOND = 1000;
  const start = window.setTimeout.bind(window);
  const stop = window.clearTimeout.bind(window);
  const today = Date.now.bind(Date);
  const sinceLoading = performance.now.bind(performance);
  const waiting = new Map();
  let skipped = 0;
  let count = 0;

  const now = () => sinceLoading() + skipped;
  const arm = (id, { due, run }) => {
    const running = start(() => {
      waiting.delete(id);
      run();
    }, Math.max(0, due - now()));
    waiting.set(id, { due, run, running });
  };
  Date.now = () => today() + skipped;
  window.Date = new Proxy(Date, { construct: (RealDate, given) => (given.length > 0 ? new RealDate(...given) : new RealDate(RealDate.now())) });
  performance.now = now;
  window.setTimeout = (run, ms = 0, ...args) => {
    count += 1;
    arm(count, { due: now() + Number(ms), run: () => run(...args) });
    return count;
  };
  window.clearTimeout = (id) => {
    const timer = waiting.get(id);
    if (!timer) return;
    stop(timer.running);
    waiting.delete(id);
  };
  window.skipSeconds = (seconds) => {
    skipped += seconds * MS_PER_SECOND;
    for (const [id, timer] of [...waiting]) {
      stop(timer.running);
      arm(id, timer);
    }
  };
}

export const SKIPPABLE_TIME = `(${makeTimeSkippable})();`;
