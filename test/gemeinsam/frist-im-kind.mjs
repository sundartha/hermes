import { env } from "node:process";
import { mock } from "node:test";

const FRIST_SCHLUESSEL = "FRIST_IM_KIND_MS";
const ABLAUF_SIGNAL = "SIGUSR2";
const EXIT_OHNE_WECKER = 1;

function lasseAufSignalAblaufen(fristMs) {
  const gestellt = mock.method(globalThis, "setTimeout");
  const geloescht = mock.method(globalThis, "clearTimeout");

  const offeneWecker = () => {
    const erledigt = new Set(geloescht.mock.calls.map(({ arguments: [wecker] }) => wecker));
    return gestellt.mock.calls.filter(({ arguments: [, ms], result }) => ms === fristMs && !erledigt.has(result));
  };

  process.on(ABLAUF_SIGNAL, () => {
    const wecker = offeneWecker();
    if (wecker.length === 0) {
      console.error(`Die Frist sollte ablaufen, aber es ist kein Wecker mit ${fristMs} ms gestellt`);
      process.exit(EXIT_OHNE_WECKER);
    }
    for (const { arguments: [arbeit, , ...werte], result } of wecker) {
      clearTimeout(result);
      arbeit(...werte);
    }
  });
}

if (env[FRIST_SCHLUESSEL] !== undefined) lasseAufSignalAblaufen(Number(env[FRIST_SCHLUESSEL]));

export const fristImKindUmgebung = (fristMs) => ({
  [FRIST_SCHLUESSEL]: String(fristMs),
  NODE_OPTIONS: `--import=${import.meta.url}`,
});

export function lasseFristAblaufen(pid) {
  process.kill(pid, ABLAUF_SIGNAL);
}

export function lasseFristAblaufenFallsVerlangt(pid) {
  if (env[FRIST_SCHLUESSEL] !== undefined) lasseFristAblaufen(pid);
}
