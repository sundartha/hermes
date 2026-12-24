import { rufnummerBeobachten } from "../gemeinsam/rufnummer.ts";

interface Knoten {
  textContent: string | null;
  readonly style: { setProperty(name: string, wert: string): void };
  readonly classList: { toggle(name: string, an: boolean): unknown };
  setAttribute(name: string, wert: string): void;
}

type Beobachter = new (rueckruf: () => void) => { observe(ziel: object, angaben: object): void };

interface Dokument {
  readonly documentElement: object;
  querySelector(auswahl: string): Knoten | null;
}

interface Fenster {
  readonly document: unknown;
  readonly HermesI18n?: { uebersetze: (schluessel: string) => string };
}

const TEXTAENDERUNG = { childList: true, characterData: true, subtree: true };
const MONATSZEILE = "{n} this month";
const HOECHSTWERT = 100;

export function prozent(text: string | null): number | null {
  const roh = String(text).trim();
  if (!/^\d+(\.\d+)?$/.test(roh)) return null;
  return Math.min(HOECHSTWERT, Number(roh));
}

function element(dokument: Dokument, auswahl: string): Knoten {
  const knoten = dokument.querySelector(auswahl);
  if (!knoten) throw new Error(`Karte ohne Element ${auswahl}`);
  return knoten;
}

export function nutzungZeigen(dokument: Dokument, Beobachtung: Beobachter): void {
  const quelle = element(dokument, '[data-mcp="planUsagePercent"]');
  const nutzung = element(dokument, ".nutzung");
  const balken = element(dokument, ".balken");
  function zeige(): void {
    const wert = prozent(quelle.textContent);
    balken.style.setProperty("--wert", `${String(wert ?? 0)}%`);
    nutzung.classList.toggle("bereit", wert !== null);
  }
  new Beobachtung(zeige).observe(quelle, TEXTAENDERUNG);
  zeige();
}

export function anrufeZeigen(dokument: Dokument, Beobachtung: Beobachter, fenster: Fenster): void {
  const anrufe = element(dokument, '[data-mcp="callsThisMonth"]');
  let anzahl: number | null = null;
  function zeige(): void {
    if (anzahl === null) return;
    const satz = fenster.HermesI18n?.uebersetze(MONATSZEILE) ?? MONATSZEILE;
    anrufe.textContent = satz.replace("{n}", String(anzahl));
  }
  function lies(): void {
    const roh = (anrufe.textContent ?? "").trim();
    if (!/^\d+$/.test(roh)) return;
    anzahl = Number(roh);
    zeige();
  }
  new Beobachtung(lies).observe(anrufe, TEXTAENDERUNG);
  new Beobachtung(zeige).observe(dokument.documentElement, { attributes: true, attributeFilter: ["lang"] });
}

export function nummerGliedern(dokument: Dokument, Beobachtung: Beobachter): void {
  const feld = dokument.querySelector('[data-mcp="number"]');
  if (feld) rufnummerBeobachten(feld, Beobachtung);
}
