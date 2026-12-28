import type { baueBuehne, ladeBild } from "../gemeinsam/fluegel-animation.ts";
import type { UI_READY_FLAG } from "../gemeinsam/bruecke-host.ts";

export type Uebersetzen = (schluessel: string) => string;

export type ErgebnisSaetze = Readonly<Record<string, string>>;

interface Uebersetzung {
  locale?: string;
  uebersetze?: Uebersetzen;
  observe?: (meta: unknown) => void;
  ERGEBNIS_SAETZE?: ErgebnisSaetze;
}

export interface Nachricht {
  data?: unknown;
}

export interface Knoten extends FluegelWirt, FluegelBild {
  textContent: string | null;
  className: string;
  firstChild: object | null;
  style?: { display: string; width: string; transform: string; opacity: string };
  readonly clientWidth?: number;
  readonly clientHeight?: number;
  readonly scrollHeight?: number;
  readonly offsetTop?: number;
  readonly offsetHeight?: number;
  scrollTop?: number;
  disabled?: boolean;
  appendChild(kind: object): unknown;
  removeChild(kind: object): unknown;
  addEventListener(art: string, hoerer: () => void): void;
  setAttribute?(name: string, wert: string): void;
  removeAttribute?(name: string): void;
  toggleAttribute?(name: string, an: boolean): unknown;
  animate?(bilder: { opacity: number }[], optionen: { duration: number; easing: string }): unknown;
}

type FluegelWirt = Parameters<typeof baueBuehne>[0];
type FluegelBild = NonNullable<Parameters<typeof ladeBild>[0]["image"]>;

interface BeschriftbarerKnoten {
  textContent: string | null;
  getAttribute(name: string): string | null;
}

export interface Dokument {
  readyState: string;
  readonly visibilityState?: string;
  documentElement: { lang: string };
  querySelector(auswahl: string): Knoten | null;
  querySelectorAll(auswahl: string): Iterable<BeschriftbarerKnoten>;
  createElement(name: string): Knoten;
  addEventListener(art: string, hoerer: () => void): void;
}

export interface KartenFenster {
  document: Dokument;
  parent?: { postMessage?: (nachricht: unknown, ziel: string) => void } | null;
  addEventListener(art: string, hoerer: (ereignis: Nachricht | null) => void, optionen?: { once: boolean }): void;
  requestAnimationFrame(rueckruf: () => void): number;
  cancelAnimationFrame(kennung: number): void;
  requestIdleCallback?: (rueckruf: () => void) => unknown;
  matchMedia?: (abfrage: string) => { matches: boolean };
  HermesI18n?: Uebersetzung;
  [UI_READY_FLAG]?: boolean;
}
