import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { METHOD_TOOL_RESULT } from "../../src/ui/widgets/gemeinsam/bruecke-host.ts";
import {
  WIDGET_AGENT_STATUS,
  WIDGET_MY_NUMBER,
  WIDGET_CALLS,
  WIDGET_CALL,
  widgetHtml,
  withI18nScript,
} from "../../src/ui/widget-catalog.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { makeDefaultState, registerTenant, setTenantGeo, tenantGeo } from "../../src/store/state-ops.js";
import { registerTools } from "../../src/mcp-tools.js";
import { FAILURE_REASON_BASE_TOKENS } from "../../src/telephony/failure-reason.ts";
import { CAP_FAILURE_REASON, BUDGET_FAILURE_REASON } from "../../src/telephony/call-lifecycle.ts";
import { BESCHRIFTUNGEN, BESCHRIFTUNGEN_META_KEY, anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import {
  nachgestelltesFenster,
  uebersetzungDerSeite,
  uebersetzungLaden,
  uebersetzungsskripte,
  uebersetzungsskripteImKoerper,
  uebersetzungsskripteImKopf,
  woerterbuch,
} from "../helpers/widget-uebersetzung.js";
import { skriptbloecke } from "./hilfe-7235-widgets.js";

const ALL_WIDGET_IDS = [WIDGET_AGENT_STATUS, WIDGET_MY_NUMBER, WIDGET_CALLS, WIDGET_CALL];
const DEFAULT_LOCALE = "en";
const SPRACHEN_OHNE_EINGECHECKTE_TABELLE = ["es", "pt-br", "el", "ja"];
const WIDGET_LOCALE_META_KEY = "hermes/locale";

function extractFailureReasonLabels(html) {
  const match = /var FAILURE_REASON_LABELS = (\{[\s\S]*?\n\s*\});/.exec(html);
  if (match === null) throw new Error("FAILURE_REASON_LABELS-Objekt-Literal nicht in call.html gefunden");
  return new Function(`return ${match[1]};`)();
}

async function servedWidgets() {
  return Promise.all(
    registeredResources(DEFAULT_LOCALE).map(async ({ name, readCallback }) => ({
      file: name,
      html: (await readCallback()).contents[0].text,
    })),
  );
}

const SERVED_WIDGETS = await servedWidgets();
const CALL_HTML_SOURCE = SERVED_WIDGETS.find(({ file }) => file === WIDGET_CALL).html;

function widgetSources() {
  return SERVED_WIDGETS;
}

test("T-i18n-locale: primaryLanguage liefert die Hauptsprache eines Sprachcodes", async () => {
  const { primaryLanguage } = await uebersetzungLaden();
  assert.equal(primaryLanguage("de-DE"), "de");
  assert.equal(primaryLanguage("fr_CH"), "fr");
});

test("T-i18n-translate: ohne mitgelieferte Beschriftung der Schluessel selbst, mit Beschriftung deren Text, ein unbekannter Schluessel bleibt Schluessel", async () => {
  const ohne = await runI18nScriptInSandbox();
  sendMeta(ohne.listeners, { [WIDGET_LOCALE_META_KEY]: "de" });
  assert.equal(uebersetze(ohne, "Duration"), "Duration", "ohne hermes/labels: der englische Schluessel");
  const mit = await runI18nScriptInSandbox();
  sendMeta(mit.listeners, anrufMeta("de"));
  assert.equal(uebersetze(mit, "Duration"), "Dauer");
  assert.equal(uebersetze(mit, "Unbekannter Key"), "Unbekannter Key");
  sendMeta(mit.listeners, anrufMeta("fr"));
  assert.equal(uebersetze(mit, "Duration"), "Durée");
});

const REAL_BASE_TOKENS = () => new Set([...FAILURE_REASON_BASE_TOKENS, CAP_FAILURE_REASON, BUDGET_FAILURE_REASON]);

test("T-i18n-failure-labels: jedes Basis-Token (Provider + intern) hat ein Label im ausgelieferten call.html", () => {
  const labels = extractFailureReasonLabels(CALL_HTML_SOURCE);
  assert.equal(labels["no-answer"], "No answer", "Extraktion liefert nicht das bekannte Bestandslabel");
  for (const token of REAL_BASE_TOKENS()) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(labels, token),
      `Basis-Token "${token}" hat kein Label in call.html#FAILURE_REASON_LABELS - failureReasonLabel() zeigt den rohen Token`,
    );
  }
});

test("T-i18n-en-default: data-i18n-Elemente tragen den Key selbst als englischen Markup-Default", () => {
  for (const { file, html } of widgetSources()) {
    for (const m of html.matchAll(/data-i18n="([^"]+)"[^>]*>([^<]*)</g)) {
      assert.equal(
        m[2],
        m[1],
        `${file}: Markup-Default "${m[2]}" weicht vom Key "${m[1]}" ab - faellt das Script aus, stimmt der EN-Text nicht`,
      );
    }
  }
});

test("T-i18n-inject: jede ausgelieferte Seite hat genau ein Skript, das HermesI18n mit locale, uebersetze, observe und ERGEBNIS_SAETZE setzt, bei calls im Buendel der Karte im <body>, sonst genau eins im Dokument, kein Platzhalter-Leak", () => {
  for (const { file, html } of widgetSources()) {
    assert.ok(!html.includes("__I18N__"), `${file}: Platzhalter nicht ersetzt`);
    if (file === WIDGET_CALLS) {
      assert.equal(uebersetzungsskripteImKopf(html).length, 0, `${file}: im <head> steht kein Skript, die Uebersetzung kommt mit dem Buendel der Karte`);
      const imKoerper = uebersetzungsskripteImKoerper(html);
      assert.equal(imKoerper.length, 1, `${file}: im <body> steht genau ein Skript, das HermesI18n setzt: das Buendel der Karte`);
      assert.equal(imKoerper[0], skriptbloecke(html).at(-2), `${file}: das Buendel der Karte steht am Ende des <body>, direkt vor der Bruecke`);
      continue;
    }
    assert.equal(
      uebersetzungsskripte(html).length,
      1,
      `${file}: im Dokument steht genau ein Skript, das beim Ausfuehren HermesI18n mit locale, uebersetze, observe und ERGEBNIS_SAETZE setzt`,
    );
  }
});

test("T-i18n-server-locale: die Resource ist EINE sprachneutrale Fassung ohne eingecheckte Sprachtabelle (T2-02)", () => {
  for (const id of ALL_WIDGET_IDS) {
    const html = widgetHtml(id);
    assert.equal(uebersetzungDerSeite(html).fenster.HermesI18n.locale, DEFAULT_LOCALE, `${id}: Start-Locale ist immer en (Pre-Mortem 2)`);
    for (const [sprache, tabelle] of Object.entries(BESCHRIFTUNGEN)) {
      assert.equal(
        html.includes(tabelle.Permissions),
        false,
        `${id}: Tabelle "${sprache}" steckt im Widget - die Beschriftungen kommen mit dem Werkzeugergebnis`,
      );
    }
    assert.equal(widgetHtml(id), html, `${id}: wiederholter Aufruf byte-stabil (kein Lazy-Init)`);
  }
});

test("T-i18n-inject-locale: withI18nScript injiziert das EINE, sprachneutrale Script (Fixture)", () => {
  const fixture = '<html><head><!--__I18N__--></head><body></body></html>';
  const out = withI18nScript(fixture);
  assert.ok(!out.includes("__I18N__"), "der Platzhalter ist ersetzt");
  const [skript] = skriptbloecke(out);
  assert.ok(skript, "an der Stelle des Platzhalters steht ein Skript");
  const seite = nachgestelltesFenster();
  vm.createContext(seite.fenster);
  vm.runInContext(skript, seite.fenster);
  assert.equal(seite.fenster.HermesI18n?.locale, DEFAULT_LOCALE, "das eingesetzte Skript startet mit locale en");
  assert.equal(typeof seite.fenster.HermesI18n?.uebersetze, "function", "das eingesetzte Skript setzt HermesI18n.uebersetze");
  assert.equal(withI18nScript("<html></html>"), "<html></html>", "ohne Platzhalter unveraendert");
});

test("T-i18n-locale-keyset: jede Sprache beschriftet mit den mitgelieferten Texten, nicht nur die Agentensprachen (kein Rueckfall auf Englisch)", async () => {
  for (const language of [...SUPPORTED_LANGUAGES, ...SPRACHEN_OHNE_EINGECHECKTE_TABELLE]) {
    const { documentElement, listeners, sandbox } = await runI18nScriptInSandbox();
    const dauer = `Dauer auf ${language}`;
    sendMeta(listeners, { [WIDGET_LOCALE_META_KEY]: language, [BESCHRIFTUNGEN_META_KEY]: { Duration: dauer } });
    assert.equal(documentElement.lang, language, `${language}: lang ist der Sprachcode des Anrufs`);
    assert.equal(
      sandbox.window.HermesI18n.uebersetze("Duration"),
      dauer,
      `Sprache "${language}" muss die mitgelieferte Beschriftung zeigen, sonst faellt sie still auf Englisch`,
    );
  }
});

test("T-i18n-hauptsprache: nach dem Werkzeugergebnis meldet das Widget die Hauptsprache des Anrufs, ein leerer Sprachcode faellt auf Englisch", async () => {
  const { listeners, sandbox } = await runI18nScriptInSandbox();
  sendLocaleMessage(listeners, "fr-CH");
  assert.equal(sandbox.window.HermesI18n.locale, "fr", "fr-CH: HermesI18n.locale ist die Hauptsprache fr");
  sendLocaleMessage(listeners, "");
  assert.equal(sandbox.window.HermesI18n.locale, DEFAULT_LOCALE, "leerer Sprachcode: HermesI18n.locale faellt auf en");
});

test("widgetHtml() ignoriert ein zusaetzliches Sprachargument - EINE Fassung, keine Sprachmatrix (ex UI-14, T2-02 invertiert)", () => {
  for (const id of ALL_WIDGET_IDS) {
    assert.equal(widgetHtml(id, "fr"), widgetHtml(id), `${id}: ein zweites Argument darf die Fassung nicht mehr aendern`);
    assert.equal(widgetHtml(id, "en"), widgetHtml(id));
  }
});

function registeredResources(language) {
  const captured = [];
  const fakeServer = {
    registerTool() {},
    registerResource(...resourceArgs) {
      const [name, , , readCallback] = resourceArgs;
      captured.push({ name, readCallback });
    },
  };
  registerTools(fakeServer, { uiHost: { enabled: true }, language });
  return captured;
}

function registeredAgentStatusResource(language) {
  return registeredResources(language).find((entry) => entry.name === WIDGET_AGENT_STATUS);
}

test("tenant.country=FR aendert die servergerenderte Widget-Resource NICHT mehr (ex UI-18, T2-02 umgebaut)", async () => {
  const s = makeDefaultState();
  registerTenant(s, "tenant_fr");
  setTenantGeo(s, "tenant_fr", { country: "FR" });
  const geo = tenantGeo(s, "tenant_fr");
  assert.equal(geo.country, "FR", "Server kennt das Land des Tenants");

  const resourceFr = registeredAgentStatusResource("fr");
  const resourceEn = registeredAgentStatusResource("en");
  assert.ok(resourceFr, "WIDGET_AGENT_STATUS-Resource wurde registriert (fr)");
  assert.ok(resourceEn, "WIDGET_AGENT_STATUS-Resource wurde registriert (en)");

  const readFr = await resourceFr.readCallback();
  const readEn = await resourceEn.readCallback();
  assert.equal(
    readFr.contents[0].text,
    readEn.contents[0].text,
    "T2-02: die Resource ist sprachneutral - eine ueber registerTools() eingespeiste " +
      "Tenant-Sprache darf sie nicht mehr aendern",
  );
  assert.equal(
    readFr.contents[0].text,
    widgetHtml(WIDGET_AGENT_STATUS),
    "die registrierte Resource bleibt identisch zur direkt geladenen Fassung",
  );
});

test("UI-03 (Mechanismus, gruen) - kein Browser-/Betrachter-Sprachsignal im ausgelieferten Widget", () => {
  const forbiddenSignal = /navigator|Accept-Language|window\.openai/;
  for (const id of ALL_WIDGET_IDS) {
    assert.doesNotMatch(widgetHtml(id), forbiddenSignal, `${id}: Betrachter-Sprachsignal im ausgelieferten HTML gefunden`);
  }
});

async function runI18nScriptInSandbox(optionen) {
  const { uebersetzungStarten } = await uebersetzungLaden();
  const seite = nachgestelltesFenster(optionen);
  uebersetzungStarten(seite.fenster);
  return { documentElement: seite.documentElement, listeners: seite.hoerer, sandbox: seite.fenster, seite };
}

function uebersetze({ sandbox }, key) {
  const { HermesI18n } = sandbox.window;
  return HermesI18n.uebersetze(key);
}

function sendMeta(listeners, meta) {
  listeners.message({ data: { method: METHOD_TOOL_RESULT, params: { _meta: meta } } });
}

function sendLocaleMessage(listeners, localeValue) {
  sendMeta(listeners, { [WIDGET_LOCALE_META_KEY]: localeValue });
}

test("UI-04 (Mechanismus, gruen) - das I18N-Script startet englisch und schaltet per tool-result um (T2-02)", async () => {
  for (const locale of ["de", "fr"]) {
    const { documentElement, listeners, sandbox } = await runI18nScriptInSandbox();
    assert.equal(documentElement.lang, DEFAULT_LOCALE, "Start-Locale ist immer en");
    assert.equal(sandbox.window.HermesI18n.locale, DEFAULT_LOCALE);
    assert.equal(sandbox.window.HermesI18n.uebersetze("Duration"), "Duration", "vor dem Umschalten: EN-Fallback");

    sendMeta(listeners, anrufMeta(locale));

    assert.equal(documentElement.lang, locale, `${locale}: documentElement.lang nach Umschalten`);
    assert.equal(sandbox.window.HermesI18n.locale, locale, `${locale}: HermesI18n.locale nach Umschalten`);
    assert.equal(sandbox.window.HermesI18n.uebersetze("Duration"), BESCHRIFTUNGEN[locale].Duration, `${locale}: t("Duration")`);
  }
});

test("UI-04b (Mechanismus, gruen) - eine Sprache ohne mitgelieferte Beschriftungen setzt lang auf ihren Code und zeigt die Schluessel, ein Nicht-String aendert eine gesetzte Locale nicht zurueck (T2-02)", async () => {
  const { documentElement, listeners, sandbox } = await runI18nScriptInSandbox();

  sendLocaleMessage(listeners, "xx");
  assert.equal(documentElement.lang, "xx", "lang traegt den vollen Sprachcode des Anrufs");
  assert.equal(sandbox.window.HermesI18n.uebersetze("Duration"), "Duration", "ohne hermes/labels -> der Schluessel");

  sendLocaleMessage(listeners, "de");
  assert.equal(sandbox.window.HermesI18n.locale, "de");

  sendLocaleMessage(listeners, { not: "a string" });
  assert.equal(sandbox.window.HermesI18n.locale, "de", "Objekt-Wert darf eine bereits gesetzte Locale nicht zuruecksetzen");
});

test("UI-07 (OCP) - eine neue Widget-Sprache braucht keinen Eintrag im Widget, die Beschriftungen kommen mit dem Werkzeugergebnis", async () => {
  const { listeners, sandbox } = await runI18nScriptInSandbox();
  const platzhalter = "PLATZHALTER-ES";
  sendMeta(listeners, { [WIDGET_LOCALE_META_KEY]: "es-ES", [BESCHRIFTUNGEN_META_KEY]: { Duration: platzhalter } });
  assert.equal(sandbox.window.HermesI18n.uebersetze("Duration"), platzhalter, "neue Sprache beschriftet aus hermes/labels");
  assert.equal(sandbox.window.HermesI18n.uebersetze("Call ended"), "Call ended", "ohne Wert der Schluessel");
});

test("UI-13 (Sicherungs-Invariante, gruen) - kein Markup-Schreibpfad im ausgelieferten Widget", () => {
  const forbiddenWrite = /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write/;
  for (const id of ALL_WIDGET_IDS) {
    assert.doesNotMatch(widgetHtml(id), forbiddenWrite, `${id}: Markup-Schreibpfad im ausgelieferten HTML gefunden`);
  }
});

test("UI-15 (Mechanismus, gruen) - der Widget-Fallback ist EN-verankert, unabhaengig vom Weltdefault", async () => {
  const { listeners, sandbox } = await runI18nScriptInSandbox();
  sendLocaleMessage(listeners, "xx");
  assert.equal(sandbox.window.HermesI18n.uebersetze("Duration"), "Duration", "ohne mitgelieferte Beschriftung -> englischer Schluessel");
});

const WIDGET_SCHLUESSEL_ANZAHL = 87;
const ERGEBNIS_SCHLUESSEL_ANZAHL = 9;

function beschriftungsElement(schluessel) {
  const element = { eigenerText: schluessel, html: null };
  element.getAttribute = (name) => (name === "data-i18n" ? schluessel : null);
  Object.defineProperty(element, "textContent", {
    get: () => element.eigenerText,
    set: (wert) => {
      element.eigenerText = String(wert);
    },
  });
  Object.defineProperty(element, "innerHTML", {
    set: (wert) => {
      element.html = String(wert);
    },
  });
  return element;
}

test("T-i18n-bestand: jeder der 87 Widget-Schluessel und der 9 Ergebnissaetze wird mit mitgeliefertem Text angezeigt, ohne Text der Schluessel selbst", async () => {
  const { WIDGET_SCHLUESSEL, ERGEBNIS_SCHLUESSEL } = woerterbuch();
  assert.equal(WIDGET_SCHLUESSEL.length, WIDGET_SCHLUESSEL_ANZAHL, "WIDGET_SCHLUESSEL behaelt seine 87 Eintraege");
  assert.equal(ERGEBNIS_SCHLUESSEL.length, ERGEBNIS_SCHLUESSEL_ANZAHL, "ERGEBNIS_SCHLUESSEL behaelt seine 9 Eintraege");
  const alle = [...WIDGET_SCHLUESSEL, ...ERGEBNIS_SCHLUESSEL];
  const text = (schluessel) => `es: ${schluessel}`;
  const mit = await runI18nScriptInSandbox();
  sendMeta(mit.listeners, { [WIDGET_LOCALE_META_KEY]: "es", [BESCHRIFTUNGEN_META_KEY]: Object.fromEntries(alle.map((schluessel) => [schluessel, text(schluessel)])) });
  const ohne = await runI18nScriptInSandbox();
  sendMeta(ohne.listeners, { [WIDGET_LOCALE_META_KEY]: "es", [BESCHRIFTUNGEN_META_KEY]: {} });
  for (const schluessel of alle) {
    assert.equal(uebersetze(mit, schluessel), text(schluessel), `"${schluessel}" zeigt den mitgelieferten Text`);
    assert.equal(uebersetze(ohne, schluessel), schluessel, `"${schluessel}" ohne Text: der Schluessel selbst`);
  }
});

test("T-i18n-saetze: HermesI18n.ERGEBNIS_SAETZE sind die Ergebnissaetze aus dem Woerterbuch", async () => {
  const { ERGEBNIS_SAETZE } = woerterbuch();
  const { sandbox } = await runI18nScriptInSandbox();
  assert.deepEqual(sandbox.HermesI18n.ERGEBNIS_SAETZE, ERGEBNIS_SAETZE);
});

test("T-i18n-data-i18n: ein Werkzeugergebnis beschriftet alle [data-i18n] neu, als Text und nie als HTML; erst de, dann fr zeigt nur franzoesisch", async () => {
  const elemente = ["Duration", "Call ended", "Reason"].map(beschriftungsElement);
  const { documentElement, listeners } = await runI18nScriptInSandbox({ beschriftungen: elemente });
  sendMeta(listeners, anrufMeta("de"));
  assert.deepEqual(elemente.map((element) => element.textContent), ["Duration", "Call ended", "Reason"].map((schluessel) => BESCHRIFTUNGEN.de[schluessel]));
  sendMeta(listeners, anrufMeta("fr"));
  assert.equal(documentElement.lang, "fr");
  assert.deepEqual(elemente.map((element) => element.textContent), ["Duration", "Call ended", "Reason"].map((schluessel) => BESCHRIFTUNGEN.fr[schluessel]), "nach fr nur franzoesische Texte");
  const markup = "<b>Durée</b>";
  sendMeta(listeners, { [WIDGET_LOCALE_META_KEY]: "fr", [BESCHRIFTUNGEN_META_KEY]: { Duration: markup } });
  assert.equal(elemente[0].textContent, markup, "die Beschriftung steht als Text");
  assert.equal(elemente[0].html, null, "keine Beschriftung wird als HTML eingesetzt");
});

test("T-i18n-fremde-beschriftungen: toString, erfundene Schluessel, Nicht-Texte und geerbte Werte aus hermes/labels werden nicht uebernommen", async () => {
  const { listeners, sandbox } = await runI18nScriptInSandbox();
  const geerbt = Object.create({ Reason: "Grund (geerbt)" });
  Object.assign(geerbt, { toString: "kein Text", "Erfundener Schluessel": "erfunden", Duration: 7, "Call ended": "Anruf beendet" });
  sendMeta(listeners, { [WIDGET_LOCALE_META_KEY]: "de", [BESCHRIFTUNGEN_META_KEY]: geerbt });
  assert.equal(uebersetze({ sandbox }, "toString"), "toString");
  assert.equal(uebersetze({ sandbox }, "Erfundener Schluessel"), "Erfundener Schluessel");
  assert.equal(uebersetze({ sandbox }, "Duration"), "Duration", "ein Nicht-Text gilt nicht");
  assert.equal(uebersetze({ sandbox }, "Reason"), "Reason", "ein geerbter Wert gilt nicht");
  assert.equal(uebersetze({ sandbox }, "Call ended"), "Anruf beendet", "ein eigener Text zu einem bekannten Schluessel gilt");
});

test("T-i18n-fremde-nachrichten: Nachrichten ohne Objekt, mit params null oder anderer method aendern nichts und werfen nicht", async () => {
  const { documentElement, listeners, sandbox, seite } = await runI18nScriptInSandbox();
  sendMeta(listeners, anrufMeta("de"));
  const nachrichten = [
    null,
    "ui/notifications/tool-result",
    { method: METHOD_TOOL_RESULT, params: null },
    { method: METHOD_TOOL_RESULT, params: "kein Objekt" },
    { method: "ui/notifications/host-context-changed", params: { _meta: anrufMeta("fr") } },
  ];
  assert.doesNotThrow(() => listeners.message(undefined), "ein Ereignis ohne Inhalt wirft nicht");
  for (const nachricht of nachrichten) {
    assert.doesNotThrow(() => seite.melde(nachricht), `${JSON.stringify(nachricht)}: wirft nicht`);
    assert.equal(documentElement.lang, "de", `${JSON.stringify(nachricht)}: lang bleibt`);
    assert.equal(sandbox.HermesI18n.locale, "de", `${JSON.stringify(nachricht)}: locale bleibt`);
    assert.equal(uebersetze({ sandbox }, "Duration"), BESCHRIFTUNGEN.de.Duration, `${JSON.stringify(nachricht)}: Beschriftung bleibt`);
  }
});

test("T-i18n-laden: steht das Dokument noch auf loading, wird erst bei DOMContentLoaded beschriftet", async () => {
  const element = beschriftungsElement("Duration");
  element.textContent = "";
  const { documentElement, seite } = await runI18nScriptInSandbox({ readyState: "loading", beschriftungen: [element] });
  assert.equal(documentElement.lang, "", "vor DOMContentLoaded bleibt lang unberuehrt");
  assert.equal(element.textContent, "", "vor DOMContentLoaded wird nicht beschriftet");
  assert.equal(typeof seite.dokumentHoerer.DOMContentLoaded, "function", "das Skript wartet auf DOMContentLoaded");
  seite.dokumentHoerer.DOMContentLoaded();
  assert.equal(documentElement.lang, DEFAULT_LOCALE);
  assert.equal(element.textContent, "Duration");
});

test("T-i18n-seiten: das Uebersetzungsskript jeder ausgelieferten Seite startet englisch und zeigt nach dem Werkzeugergebnis die mitgelieferten Texte", () => {
  for (const { file, html } of widgetSources()) {
    const seite = uebersetzungDerSeite(html);
    assert.equal(seite.documentElement.lang, DEFAULT_LOCALE, `${file}: lang startet en`);
    assert.equal(seite.fenster.HermesI18n.uebersetze("Duration"), "Duration", `${file}: vor dem Werkzeugergebnis der Schluessel`);
    seite.werkzeugergebnis({ ...anrufMeta("fr"), [WIDGET_LOCALE_META_KEY]: "fr-CH" });
    assert.equal(seite.documentElement.lang, "fr-CH", `${file}: lang ist der volle Sprachcode`);
    assert.equal(seite.fenster.HermesI18n.locale, "fr", `${file}: locale ist die Hauptsprache`);
    assert.equal(seite.fenster.HermesI18n.uebersetze("Duration"), BESCHRIFTUNGEN.fr.Duration, `${file}: mitgelieferter Text`);
  }
});
