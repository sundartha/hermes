import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { WIDGET_LOCALE_META_KEY, WIDGET_SCHLUESSEL, primaryLanguage, I18N_SCRIPT } from "../../src/ui/widget-i18n.js";
import { METHOD_TOOL_RESULT } from "../../src/ui/widget-bind.js";
import {
  WIDGET_AGENT_STATUS,
  WIDGET_MY_NUMBER,
  WIDGET_CALLS,
  WIDGET_CALL,
  widgetHtml,
  withI18nScript,
} from "../../src/ui/widget-catalog.ts";
import { SUPPORTED_LANGUAGES, localeFor } from "../../src/i18n/locales.ts";
import { makeDefaultState, registerTenant, setTenantGeo, tenantGeo } from "../../src/store/state-ops.js";
import { setWorldDefaultLanguageEnabled } from "../../src/konfiguration/standardsprache.ts";
import { registerTools } from "../../src/mcp-tools.js";
import { FAILURE_REASON_BASE_TOKENS } from "../../src/telephony/failure-reason.ts";
import { CAP_FAILURE_REASON, BUDGET_FAILURE_REASON } from "../../src/telephony/call-lifecycle.ts";
import { BESCHRIFTUNGEN, BESCHRIFTUNGEN_META_KEY, anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";

const ALL_WIDGET_IDS = [WIDGET_AGENT_STATUS, WIDGET_MY_NUMBER, WIDGET_CALLS, WIDGET_CALL];
const DEFAULT_LOCALE = "en";
const SPRACHEN_OHNE_EINGECHECKTE_TABELLE = ["es", "pt-br", "el", "ja"];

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
const FAILURE_REASON_LABEL_VALUES = Object.values(extractFailureReasonLabels(CALL_HTML_SOURCE));
const DYNAMIC_KEYS = [...FAILURE_REASON_LABEL_VALUES, "Result being evaluated"];

function widgetSources() {
  return SERVED_WIDGETS;
}

test("T-i18n-locale: primaryLanguage liefert die Hauptsprache eines Sprachcodes", () => {
  assert.equal(primaryLanguage("de-DE"), "de");
  assert.equal(primaryLanguage("fr_CH"), "fr");
});

test("T-i18n-translate: ohne mitgelieferte Beschriftung der Schluessel selbst, mit Beschriftung deren Text, ein unbekannter Schluessel bleibt Schluessel", () => {
  const ohne = runI18nScriptInSandbox();
  sendMeta(ohne.listeners, { [WIDGET_LOCALE_META_KEY]: "de" });
  assert.equal(uebersetze(ohne, "Duration"), "Duration", "ohne hermes/labels: der englische Schluessel");
  const mit = runI18nScriptInSandbox();
  sendMeta(mit.listeners, anrufMeta("de"));
  assert.equal(uebersetze(mit, "Duration"), "Dauer");
  assert.equal(uebersetze(mit, "Unbekannter Key"), "Unbekannter Key");
  sendMeta(mit.listeners, anrufMeta("fr"));
  assert.equal(uebersetze(mit, "Duration"), "Durée");
});

test("T-i18n-keys-covered: jeder data-i18n-/t()-Key der Widget-Quellen steht im englischen Schluesselbestand", () => {
  const used = new Set(DYNAMIC_KEYS);
  for (const { html } of widgetSources()) {
    for (const m of html.matchAll(/data-i18n="([^"]+)"/g)) used.add(m[1]);
    for (const m of html.matchAll(/\bt\("([^"]+)"\)/g)) used.add(m[1]);
  }
  assert.ok(used.size >= 20, `unerwartet wenige Keys gefunden (${used.size}) - Extraktion kaputt?`);
  for (const key of used) {
    assert.ok(WIDGET_SCHLUESSEL.includes(key), `Key "${key}" fehlt im Schluesselbestand (wird fuer keine Sprache erzeugt)`);
  }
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

test("T-i18n-inject: I18N_SCRIPT ist in ALLEN 4 Widget-HTML injiziert, kein Platzhalter-Leak", () => {
  for (const id of ALL_WIDGET_IDS) {
    const html = widgetHtml(id);
    assert.ok(html.includes("window.HermesI18n"), `${id}: HermesI18n fehlt`);
    assert.ok(!html.includes("__I18N__"), `${id}: Platzhalter nicht ersetzt`);
    const i18nAt = html.indexOf("window.HermesI18n");
    const bodyAt = html.indexOf("<body");
    assert.ok(i18nAt < bodyAt, `${id}: I18N_SCRIPT muss im <head> stehen (vor Inline-Skripten)`);
  }
});

test("T-i18n-server-locale: die Resource ist EINE sprachneutrale Fassung ohne eingecheckte Sprachtabelle (T2-02)", () => {
  for (const id of ALL_WIDGET_IDS) {
    const html = widgetHtml(id);
    assert.ok(html.includes('var locale = "en"'), `${id}: Start-Locale ist immer en (Pre-Mortem 2)`);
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
  assert.ok(out.includes('var locale = "en"') && !out.includes("__I18N__"));
  assert.equal(withI18nScript("<html></html>"), "<html></html>", "ohne Platzhalter unveraendert");
});

test("T-i18n-locale-keyset: jede Sprache beschriftet mit den mitgelieferten Texten, nicht nur die Agentensprachen (kein Rueckfall auf Englisch)", () => {
  for (const language of [...SUPPORTED_LANGUAGES, ...SPRACHEN_OHNE_EINGECHECKTE_TABELLE]) {
    const { documentElement, listeners, sandbox } = runI18nScriptInSandbox();
    const dauer = `Dauer auf ${language}`;
    sendMeta(listeners, { [WIDGET_LOCALE_META_KEY]: language, [BESCHRIFTUNGEN_META_KEY]: { Duration: dauer } });
    assert.equal(documentElement.lang, language, `${language}: lang ist der Sprachcode des Anrufs`);
    assert.equal(
      sandbox.window.HermesI18n.t("Duration"),
      dauer,
      `Sprache "${language}" muss die mitgelieferte Beschriftung zeigen, sonst faellt sie still auf Englisch`,
    );
  }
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

function scriptBodyOf(script) {
  return script.match(/<script>([\s\S]*)<\/script>/)[1];
}

function runI18nScriptInSandbox() {
  const documentElement = { lang: "" };
  const listeners = {};
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.document = {
    documentElement,
    readyState: "complete",
    querySelectorAll: () => [],
    addEventListener() {},
  };
  sandbox.addEventListener = (type, handler) => {
    listeners[type] = handler;
  };
  vm.createContext(sandbox);
  vm.runInContext(scriptBodyOf(I18N_SCRIPT), sandbox);
  return { documentElement, listeners, sandbox };
}

function uebersetze({ sandbox }, key) {
  const { HermesI18n } = sandbox.window;
  return HermesI18n.t(key);
}

function sendMeta(listeners, meta) {
  listeners.message({ data: { method: METHOD_TOOL_RESULT, params: { _meta: meta } } });
}

function sendLocaleMessage(listeners, localeValue) {
  sendMeta(listeners, { [WIDGET_LOCALE_META_KEY]: localeValue });
}

test("UI-04 (Mechanismus, gruen) - das I18N-Script startet englisch und schaltet per tool-result um (T2-02)", () => {
  for (const locale of ["de", "fr"]) {
    const { documentElement, listeners, sandbox } = runI18nScriptInSandbox();
    assert.equal(documentElement.lang, DEFAULT_LOCALE, "Start-Locale ist immer en");
    assert.equal(sandbox.window.HermesI18n.locale, DEFAULT_LOCALE);
    assert.equal(sandbox.window.HermesI18n.t("Duration"), "Duration", "vor dem Umschalten: EN-Fallback");

    sendMeta(listeners, anrufMeta(locale));

    assert.equal(documentElement.lang, locale, `${locale}: documentElement.lang nach Umschalten`);
    assert.equal(sandbox.window.HermesI18n.locale, locale, `${locale}: HermesI18n.locale nach Umschalten`);
    assert.equal(sandbox.window.HermesI18n.t("Duration"), BESCHRIFTUNGEN[locale].Duration, `${locale}: t("Duration")`);
  }
});

test("UI-04b (Mechanismus, gruen) - eine Sprache ohne mitgelieferte Beschriftungen setzt lang auf ihren Code und zeigt die Schluessel, ein Nicht-String aendert eine gesetzte Locale nicht zurueck (T2-02)", () => {
  const { documentElement, listeners, sandbox } = runI18nScriptInSandbox();

  sendLocaleMessage(listeners, "xx");
  assert.equal(documentElement.lang, "xx", "lang traegt den vollen Sprachcode des Anrufs");
  assert.equal(sandbox.window.HermesI18n.t("Duration"), "Duration", "ohne hermes/labels -> der Schluessel");

  sendLocaleMessage(listeners, "de");
  assert.equal(sandbox.window.HermesI18n.locale, "de");

  sendLocaleMessage(listeners, { not: "a string" });
  assert.equal(sandbox.window.HermesI18n.locale, "de", "Objekt-Wert darf eine bereits gesetzte Locale nicht zuruecksetzen");
});

test("UI-07 (OCP) - eine neue Widget-Sprache braucht keinen Eintrag im Widget, die Beschriftungen kommen mit dem Werkzeugergebnis", () => {
  const { listeners, sandbox } = runI18nScriptInSandbox();
  const platzhalter = "PLATZHALTER-ES";
  sendMeta(listeners, { [WIDGET_LOCALE_META_KEY]: "es-ES", [BESCHRIFTUNGEN_META_KEY]: { Duration: platzhalter } });
  assert.equal(sandbox.window.HermesI18n.t("Duration"), platzhalter, "neue Sprache beschriftet aus hermes/labels");
  assert.equal(sandbox.window.HermesI18n.t("Call ended"), "Call ended", "ohne Wert der Schluessel");
});

test("UI-13 (Sicherungs-Invariante, gruen) - kein Markup-Schreibpfad im ausgelieferten Widget", () => {
  const forbiddenWrite = /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write/;
  for (const id of ALL_WIDGET_IDS) {
    assert.doesNotMatch(widgetHtml(id), forbiddenWrite, `${id}: Markup-Schreibpfad im ausgelieferten HTML gefunden`);
  }
});

test("UI-15 (Mechanismus, gruen) - der Widget-Fallback ist EN-verankert, unabhaengig vom Weltdefault", () => {
  try {
    setWorldDefaultLanguageEnabled(false);
    const { listeners, sandbox } = runI18nScriptInSandbox();
    sendLocaleMessage(listeners, "xx");
    assert.equal(sandbox.window.HermesI18n.t("Duration"), "Duration", "ohne mitgelieferte Beschriftung -> englischer Schluessel");
    assert.equal(localeFor("xx").language, "de", "Kontrast: die Sprach-Achse faellt (Vor-Flip) auf de zurueck");
  } finally {
    setWorldDefaultLanguageEnabled(true);
  }
});
