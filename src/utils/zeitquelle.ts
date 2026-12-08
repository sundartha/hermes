export type Wecker = ReturnType<typeof setTimeout>;
export type Takt = ReturnType<typeof setInterval>;

interface Stand {
  eingefroren: number | null;
  monotonEingefroren: number | null;
  versatz: number;
}

const stand: Stand = { eingefroren: null, monotonEingefroren: null, versatz: 0 };

export function jetztMs(): number {
  return stand.eingefroren ?? Date.now() + stand.versatz;
}

export function jetztDatum(): Date {
  if (stand.eingefroren === null && stand.versatz === 0) {
    return new Date();
  }
  return new Date(jetztMs());
}

export function monotonMs(): number {
  return stand.monotonEingefroren ?? performance.now() + stand.versatz;
}

export function setzeWecker(aufgabe: () => void, ms?: number): Wecker {
  return setTimeout(aufgabe, ms);
}

export function loescheWecker(wecker: Wecker | undefined): void {
  clearTimeout(wecker);
}

export function setzeTakt(aufgabe: () => void, ms?: number): Takt {
  return setInterval(aufgabe, ms);
}

export function loescheTakt(takt: Takt | undefined): void {
  clearInterval(takt);
}

export function schlafe(ms: number): Promise<void> {
  return new Promise((fertig) => {
    setTimeout(fertig, ms);
  });
}

export function fristSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}

function anhalten(): void {
  stand.eingefroren ??= jetztMs();
  stand.monotonEingefroren ??= monotonMs();
}

function vorstellen(ms: number): void {
  if (stand.eingefroren !== null && stand.monotonEingefroren !== null) {
    stand.eingefroren += ms;
    stand.monotonEingefroren += ms;
    return;
  }
  stand.versatz += ms;
}

function freigeben(): void {
  stand.eingefroren = null;
  stand.monotonEingefroren = null;
  stand.versatz = 0;
}

export interface TestUhr {
  anhalten: () => void;
  vorstellen: (ms: number) => void;
  freigeben: () => void;
}

export const testUhr: TestUhr = Object.freeze({ anhalten, vorstellen, freigeben });

export function steuereTestUhr(): TestUhr {
  return testUhr;
}
