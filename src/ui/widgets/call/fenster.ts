import type { UI_READY_FLAG } from "./konstanten.ts";

export type Uebersetzen = (schluessel: string) => string;

export interface ErgebnisSaetze {
  grund: Readonly<Record<string, string>>;
  terminOffen?: string;
  terminBestaetigt?: string;
  gegenseite?: string;
  nichtGenannt?: string;
}

interface Uebersetzung {
  locale?: string;
  uebersetze?: Uebersetzen;
  observe?: (meta: unknown) => void;
  ERGEBNIS_SAETZE?: ErgebnisSaetze;
}

export interface FluegelGriff {
  setStatus(status: string): void;
}

interface FluegelEngine {
  mount?: (wirt: Knoten, optionen: object) => FluegelGriff;
}

export interface Nachricht {
  data?: unknown;
}

export interface Knoten {
  textContent: string | null;
  className: string;
  firstChild: object | null;
  style?: { display: string };
  disabled?: boolean;
  src?: string;
  appendChild(kind: object): unknown;
  removeChild(kind: object): unknown;
  addEventListener(art: string, hoerer: () => void): void;
  setAttribute?(name: string, wert: string): void;
  removeAttribute?(name: string): void;
  animate?(bilder: { opacity: number }[], optionen: { duration: number; easing: string }): unknown;
}

export interface Dokument {
  documentElement: object;
  querySelector(auswahl: string): Knoten | null;
  createElement(name: string): Knoten;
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
  HermesWingCanvas?: FluegelEngine;
  [UI_READY_FLAG]?: boolean;
}
