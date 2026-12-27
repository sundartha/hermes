import { feld } from "../gemeinsam/ist-objekt.ts";
import { METHOD_TOOL_RESULT } from "../gemeinsam/nachrichten.ts";
import { rufnummerGliedern } from "../gemeinsam/rufnummer.ts";
import { primaryLanguage } from "../gemeinsam/uebersetzung.ts";
import type { Knoten } from "./knoten.ts";
import { schritteSetzen } from "./schritte.ts";

const STEP_MS = 90;
const VERPASST = ["Failed", "Cancelled"];
const ZEIT_FORMAT = { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" } as const;

interface Beobachter {
  observe(ziel: unknown, optionen: { childList?: boolean; attributes?: boolean; attributeFilter?: string[] }): void;
}

export interface ListenFenster {
  document: {
    documentElement: { lang: string };
    querySelector(auswahl: string): Knoten | null;
    createElement(name: string): Knoten;
  };
  MutationObserver: new (rueckruf: () => void) => Beobachter;
  addEventListener(art: string, hoerer: (ereignis: { data?: unknown } | null) => void): void;
  HermesI18n?: { uebersetze?: (schluessel: string) => string };
}

function zeitSetzen(knoten: Knoten | null, sprache: string | undefined): void {
  if (!knoten) return;
  const gemerkt = knoten.getAttribute("data-iso");
  const iso = gemerkt ?? knoten.textContent ?? "";
  if (gemerkt === null) knoten.setAttribute("data-iso", iso);
  const moment = new Date(iso);
  if (Number.isNaN(moment.getTime())) return;
  const ziel = knoten;
  ziel.textContent = moment.toLocaleString(sprache, ZEIT_FORMAT);
}

export function anruflisteStarten(fenster: ListenFenster): void {
  const dokument = fenster.document;
  const liste = dokument.querySelector('[data-mcp="calls"]');
  if (!liste) return;
  const vor = dokument.querySelector('[data-kopf="vor"]');
  const zahl = dokument.querySelector('[data-kopf="zahl"]');
  const nach = dokument.querySelector('[data-kopf="nach"]');
  let anrufe: unknown[] | null = null;

  function uebersetzt(schluessel: string): string {
    const i18n = fenster.HermesI18n;
    return i18n && typeof i18n.uebersetze === "function" ? i18n.uebersetze(schluessel) : schluessel;
  }
  function setze(knoten: Knoten | null, schluessel: string): void {
    if (!knoten) return;
    const ziel = knoten;
    ziel.setAttribute("data-i18n", schluessel);
    ziel.textContent = uebersetzt(schluessel);
  }
  function zahlwort(menge: number): string {
    const schluessel = `number ${String(menge)}`;
    const wort = uebersetzt(schluessel);
    return wort === schluessel ? String(menge) : wort;
  }
  function kopf(): void {
    if (!anrufe || !zahl) return;
    const anzahl = anrufe.length;
    if (anzahl === 0) {
      setze(vor, "Hermes has handled");
      zahl.textContent = uebersetzt("no calls");
      setze(nach, "yet.");
      return;
    }
    setze(vor, "Hermes handled");
    zahl.textContent = uebersetzt(anzahl === 1 ? "{n} call" : "{n} calls").replace("{n}", zahlwort(anzahl));
    setze(nach, "recently.");
  }
  function zelle(zeile: Knoten, name: string): Knoten | null {
    return zeile.querySelector(`[data-field="${name}"]`);
  }
  function inhaltSetzen(zeile: Knoten, anruf: unknown): void {
    zeitSetzen(zelle(zeile, "startedAt"), primaryLanguage(dokument.documentElement.lang) || undefined);
    if (feld(anruf, "result_pending") === true) setze(zelle(zeile, "result_summary"), "Result being evaluated");
    schritteSetzen({ doc: dokument, beschrifte: setze }, zeile, anruf);
  }
  function inhalte(): void {
    let index = 0;
    for (const zeile of liste?.children ?? []) inhaltSetzen(zeile, anrufe?.[index++]);
  }
  function kreisBauen(richtung: Knoten, status: Knoten): Knoten {
    const art = richtung.getAttribute("data-i18n") === "Inbound" ? "ein" : "aus";
    const verpasst = VERPASST.includes(status.getAttribute("data-i18n") ?? "") ? " verpasst" : "";
    const kreis = dokument.createElement("span");
    kreis.className = `kreis ${art}${verpasst}`;
    kreis.setAttribute("role", "img");
    kreis.setAttribute("aria-label", `${richtung.textContent ?? ""}, ${status.textContent ?? ""}`);
    return kreis;
  }
  function nameSetzen(gegenueber: Knoten): void {
    const name = gegenueber;
    if ((name.textContent ?? "") === "") name.textContent = uebersetzt("Unknown number");
    rufnummerGliedern(name);
  }
  function markiere(zeile: Knoten, index: number): void {
    if (zeile.querySelector(".kreis")) return;
    const richtung = zelle(zeile, "direction");
    const status = zelle(zeile, "status");
    const gegenueber = zelle(zeile, "counterparty");
    if (!richtung || !status || !gegenueber) return;
    zeile.insertBefore(kreisBauen(richtung, status), zeile.firstChild);
    nameSetzen(gegenueber);
    const reihe = zeile;
    reihe.classList.add("rise");
    reihe.style.animationDelay = `${String(index * STEP_MS)}ms`;
  }
  function zeilen(): void {
    inhalte();
    let index = 0;
    for (const zeile of liste?.children ?? []) markiere(zeile, index++);
  }
  new fenster.MutationObserver(zeilen).observe(liste, { childList: true });
  new fenster.MutationObserver(() => {
    kopf();
    inhalte();
  }).observe(dokument.documentElement, { attributes: true, attributeFilter: ["lang"] });
  fenster.addEventListener("message", (ereignis) => {
    const nachricht = ereignis?.data;
    if (feld(nachricht, "method") !== METHOD_TOOL_RESULT) return;
    const ergebnis: unknown = feld(feld(nachricht, "params"), "structuredContent");
    const calls = feld(ergebnis, "calls");
    if (!Array.isArray(calls)) return;
    anrufe = calls;
    kopf();
  });
}
