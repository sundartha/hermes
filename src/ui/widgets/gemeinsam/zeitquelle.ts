export const MS_PER_SECOND = 1000;

type Rueckruf = (...weitere: unknown[]) => void;
type WeckerKennung = ReturnType<typeof setTimeout>;
type TaktKennung = ReturnType<typeof setInterval>;

function browserUhr(): { now?: () => number } | undefined {
  return globalThis.performance;
}

export function jetztMs(): number {
  const uhr = browserUhr();
  return typeof uhr?.now === "function" ? uhr.now() : Date.now();
}

export function stelleWecker(rueckruf: Rueckruf, fristMs: number, ...weitere: unknown[]): WeckerKennung {
  return setTimeout(rueckruf, fristMs, ...weitere);
}

export function loescheWecker(kennung: WeckerKennung | undefined): unknown {
  const loesche: (alt: WeckerKennung | undefined) => unknown = clearTimeout;
  return loesche(kennung);
}

export function stelleTakt(rueckruf: Rueckruf, abstandMs: number, ...weitere: unknown[]): TaktKennung {
  return setInterval(rueckruf, abstandMs, ...weitere);
}

export function loescheTakt(kennung: TaktKennung | undefined): unknown {
  const loesche: (alt: TaktKennung | undefined) => unknown = clearInterval;
  return loesche(kennung);
}
