import assert from "node:assert/strict";
import vm from "node:vm";

import { skriptbloecke } from "../gemeinsam/hilfe-7235-widgets.js";

const WERKZEUGERGEBNIS = "ui/notifications/tool-result";
const SPRACHE_META_KEY = "hermes/locale";
const BESCHRIFTUNGEN_META_KEY = "hermes/labels";
const PROBESPRACHE = "xx";

const woerterbuchModul = await import("../../src/ui/widgets/gemeinsam/woerterbuch.ts").catch(() => ({}));

export function woerterbuch() {
  assert.ok(
    Array.isArray(woerterbuchModul.WIDGET_SCHLUESSEL) && Array.isArray(woerterbuchModul.ERGEBNIS_SCHLUESSEL),
    "src/ui/widgets/gemeinsam/woerterbuch.ts ist die eine Quelle des Woerterbuchs der Widgets (WIDGET_SCHLUESSEL, ERGEBNIS_SAETZE, ERGEBNIS_SCHLUESSEL und die Meta-Schluessel)",
  );
  return woerterbuchModul;
}

export async function uebersetzungLaden() {
  const modul = await import("../../src/ui/widgets/gemeinsam/uebersetzung.ts").catch(() => ({}));
  assert.equal(
    typeof modul.uebersetzungStarten,
    "function",
    "src/ui/widgets/gemeinsam/uebersetzung.ts stellt uebersetzungStarten(fenster) bereit, das HermesI18n im Fenster setzt",
  );
  return modul;
}

const FLUEGEL_PLATZ = "[data-wing-canvas]";

function neutralesElement() {
  return {
    textContent: "",
    style: { setProperty() {} },
    classList: { toggle() {} },
    setAttribute() {},
    firstChild: null,
    appendChild: (kind) => kind,
    removeChild: (kind) => kind,
  };
}

class NeutralerBeobachter {
  observe() {}
}

export function nachgestelltesFenster({ readyState = "complete", beschriftungen = [] } = {}) {
  const documentElement = { lang: "" };
  const hoerer = {};
  const dokumentHoerer = {};
  const fenster = {};
  fenster.window = fenster;
  fenster.document = {
    documentElement,
    readyState,
    querySelectorAll: (selektor) => (selektor === "[data-i18n]" ? beschriftungen : []),
    querySelector: (selektor) => (selektor === FLUEGEL_PLATZ ? null : neutralesElement()),
    createElement: () => neutralesElement(),
    addEventListener: (art, fn) => {
      dokumentHoerer[art] = fn;
    },
  };
  fenster.MutationObserver = NeutralerBeobachter;
  fenster.addEventListener = (art, fn) => {
    const bisherige = hoerer[art];
    hoerer[art] = bisherige
      ? (ereignis) => {
          bisherige(ereignis);
          fn(ereignis);
        }
      : fn;
  };
  return {
    fenster,
    documentElement,
    hoerer,
    dokumentHoerer,
    melde: (data) => hoerer.message({ data }),
    werkzeugergebnis: (meta) => hoerer.message({ data: { method: WERKZEUGERGEBNIS, params: { _meta: meta } } }),
  };
}

function setztUebersetzung(code) {
  const seite = nachgestelltesFenster();
  vm.createContext(seite.fenster);
  try {
    vm.runInContext(code, seite.fenster);
  } catch {
    return false;
  }
  const api = seite.fenster.HermesI18n;
  return (
    typeof api === "object" &&
    api !== null &&
    typeof api.locale === "string" &&
    typeof api.uebersetze === "function" &&
    typeof api.observe === "function" &&
    typeof api.ERGEBNIS_SAETZE === "object"
  );
}

export function uebersetzungsskripteImKopf(html) {
  const kopf = html.slice(0, html.indexOf("<body"));
  return skriptbloecke(kopf).filter((code) => setztUebersetzung(code));
}

export function uebersetzungsskripteImKoerper(html) {
  const koerper = html.slice(html.indexOf("<body"));
  return skriptbloecke(koerper).filter((code) => setztUebersetzung(code));
}

export function uebersetzungsskripte(html) {
  return skriptbloecke(html).filter((code) => setztUebersetzung(code));
}

export function uebersetzungDerSeite(html, optionen) {
  const [skript] = uebersetzungsskripte(html);
  assert.ok(skript, "die Seite bringt das Skript mit, das beim Ausfuehren HermesI18n mit locale, uebersetze, observe und ERGEBNIS_SAETZE setzt");
  const seite = nachgestelltesFenster(optionen);
  vm.createContext(seite.fenster);
  vm.runInContext(skript, seite.fenster);
  return seite;
}

export function seiteKenntSchluessel(html, schluesselListe) {
  const seite = uebersetzungDerSeite(html);
  const probe = (schluessel) => `«${schluessel}»`;
  seite.werkzeugergebnis({
    [SPRACHE_META_KEY]: PROBESPRACHE,
    [BESCHRIFTUNGEN_META_KEY]: Object.fromEntries(schluesselListe.map((schluessel) => [schluessel, probe(schluessel)])),
  });
  const unbekannt = schluesselListe.filter((schluessel) => seite.fenster.HermesI18n.uebersetze(schluessel) !== probe(schluessel));
  assert.deepEqual(unbekannt, [], "das Uebersetzungsskript der Seite kennt jeden Schluessel aus src/ui/widgets/gemeinsam/woerterbuch.ts");
}
