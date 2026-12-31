import { test } from "node:test";
import assert from "node:assert/strict";
import { METHOD_TOOL_RESULT } from "../../src/ui/widgets/gemeinsam/bruecke-host.ts";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { FAILURE_REASON_BASE_TOKENS } from "../../src/begriffe/failure-reason.ts";
import { CAP_FAILURE_REASON, BUDGET_FAILURE_REASON } from "../../src/anrufe/eingang.ts";
import { BESCHRIFTUNGEN, BESCHRIFTUNGEN_META_KEY, anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import {
  nachgestelltesFenster,
  uebersetzungDerSeite,
  uebersetzungLaden,
  woerterbuch,
} from "../helpers/widget-uebersetzung.js";
import { ausKarte } from "../helpers/anrufkarte-quelle.js";

const WIDGET_CALLS = "calls";
const ALL_WIDGET_IDS = ["agent-status", "my-number", WIDGET_CALLS, "call"];
const DEFAULT_LOCALE = "en";
const WIDGET_LOCALE_META_KEY = "hermes/locale";

async function servedWidgets(language) {
  return Promise.all(
    registeredResources(language).map(async ({ name, readCallback }) => ({
      file: name,
      html: (await readCallback()).contents[0].text,
    })),
  );
}

const SERVED_WIDGETS = await servedWidgets(DEFAULT_LOCALE);

function widgetSources() {
  return SERVED_WIDGETS;
}

function servedHtml(id) {
  return SERVED_WIDGETS.find(({ file }) => file === id).html;
}

test("T-i18n-locale: primaryLanguage liefert die Hauptsprache eines Sprachcodes", async () => {
  const { primaryLanguage } = await uebersetzungLaden();
  assert.equal(primaryLanguage("de-DE"), "de");
  assert.equal(primaryLanguage("fr_CH"), "fr");
});

const REAL_BASE_TOKENS = () => new Set([...FAILURE_REASON_BASE_TOKENS, CAP_FAILURE_REASON, BUDGET_FAILURE_REASON]);

test("T-i18n-failure-labels: jedes Basis-Token (Provider + intern) hat ein Label in der Anrufkarte", async () => {
  const labels = await ausKarte("konstanten", "FAILURE_REASON_LABELS");
  assert.equal(labels["no-answer"], "No answer", "die Tabelle traegt nicht das bekannte Bestandslabel");
  for (const token of REAL_BASE_TOKENS()) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(labels, token),
      `Basis-Token "${token}" hat kein Label in call/konstanten.ts#FAILURE_REASON_LABELS - die Karte zeigt nur "Failed"`,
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

function registeredResources(language) {
  const captured = [];
  const fakeServer = {
    registerTool() {},
    registerResource(...resourceArgs) {
      const [name, uri, , readCallback] = resourceArgs;
      if (typeof uri !== "string") return;
      captured.push({ name, readCallback });
    },
  };
  registerTools(fakeServer, mitTexterzeugung({ uiHost: { enabled: true }, language }));
  return captured;
}

test("tenant.country=FR aendert die servergerenderten Widget-Resources NICHT mehr (ex UI-18, T2-02 umgebaut)", async () => {
  const en = await servedWidgets("en");
  assert.deepEqual(en.map(({ file }) => file).sort(), [...ALL_WIDGET_IDS].sort(), "alle vier Widgets sind registriert");
  for (const { file, html } of await servedWidgets("fr")) {
    assert.ok(html === en.find((widget) => widget.file === file).html, `${file}: die Tenant-Sprache darf die Resource nicht aendern`);
    assert.ok(html === servedHtml(file), `${file}: wiederholtes Registrieren und Lesen ist byte-stabil`);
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

test("Ist die Karte deutsch, lässt ein ungültiger Sprachwert sie deutsch", async () => {
  const { listeners, sandbox } = await runI18nScriptInSandbox();
  sendMeta(listeners, anrufMeta("de"));
  sendLocaleMessage(listeners, { not: "a string" });
  assert.equal(sandbox.HermesI18n.locale, "de");
  assert.equal(uebersetze({ sandbox }, "Duration"), "Dauer");
});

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

test("T-i18n-bestand: jeder Widget-Schluessel und jeder Ergebnissatz wird mit mitgeliefertem Text angezeigt, ohne Text der Schluessel selbst", async () => {
  const { WIDGET_SCHLUESSEL, ERGEBNIS_SCHLUESSEL } = woerterbuch();
  assert.notEqual(WIDGET_SCHLUESSEL.length, 0, "es gibt Widget-Schluessel");
  assert.notEqual(ERGEBNIS_SCHLUESSEL.length, 0, "es gibt Ergebnissaetze");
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
