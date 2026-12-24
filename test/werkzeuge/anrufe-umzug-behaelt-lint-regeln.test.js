import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });

const EINTRAGS_REGELN = ["no-restricted-globals", "no-restricted-imports", "no-restricted-properties", "no-restricted-syntax"];

const NACH_ANRUFE = [
  "src/call-duration.ts",
  "src/callee-is-owner.ts",
  "src/diagnostic-retention.ts",
  ...["inbound-bridges", "inbound-fristen", "inbound-rueckfall", "inbound-uebergabe-gescheitert", "outbound-weg", "vorspann-ablauf-typen", "vorspann-ablauf", "vorspann-bruecke", "vorspann-fristen", "vorspann-ohne-zustand"].map((name) => `src/elevenlabs/${name}.ts`),
  ...[
    "alert-sms",
    "anruf-abgleich",
    "anruf-abschluss",
    "anruf-fristen",
    "anruf-vorlauf",
    "antwortdauer",
    "call-dedup",
    "call-finish",
    "call-lifecycle",
    "call-termination",
    "ende-anspruch",
    "ergebnis-zustand",
    "fristen-lauf",
    "gates-bestanden",
    "inbound-path",
    "outage-classes",
    "outage-detection",
    "outage-report",
    "outbound-config-soll",
    "outbound-gates",
    "reattach",
    "sprechpfad",
    "vorfall-koerper",
    "webhook-idempotenz",
  ].map((name) => `src/telephony/${name}.ts`),
];
const NACH_ANRUFE_ROUTEN = ["_call-request", "api-calls", "api-read", "voice", "webhooks-elevenlabs-init", "webhooks-elevenlabs"].map((name) => `src/routes/${name}.ts`);
const NACH_BEGRIFFE = [
  "src/telephony/failure-reason.ts",
  "src/telephony/sip-call-id.ts",
  "src/telephony/number-denylist.ts",
  "src/call-memory.ts",
  "src/call-result.ts",
  "src/elevenlabs/inbound-bridge-state.ts",
  "src/elevenlabs/inbound-path-decision.ts",
  "src/anrufe/start/anrufstart.ts",
];
const NACH_NUMMERN = ["inbound-trunk-beleg", "nummern-port", "nummern-registrierung"].map((name) => `src/elevenlabs/${name}.ts`);

const ZUM_SPRACHAGENTEN = [
  ...["adapters/anthropic", "adapters/deepseek", "anbieter", "messages", "registry", "tool-choice", "transient-errors"].map((name) => `llm/${name}.ts`),
  ...["adapters/anthropic-web-search.ts", "adapters/exa-search.js", "in-call.ts", "lookup-guard.ts", "registry.ts", "sanitize.ts"].map((name) => `research/${name}`),
  "claude.js",
  "precall-briefing.js",
];

const dateiname = (pfad) => pfad.slice(pfad.lastIndexOf("/") + 1);

const UMZUEGE = [
  ...NACH_ANRUFE.map((alt) => [alt, `src/anrufe/${dateiname(alt)}`]),
  ...NACH_ANRUFE_ROUTEN.map((alt) => [alt, `src/anrufe/routen/${dateiname(alt)}`]),
  ...NACH_BEGRIFFE.map((alt) => [alt, `src/begriffe/${dateiname(alt)}`]),
  ["src/llm/provider.ts", "src/begriffe/llm-provider.ts"],
  ["src/telephony/ergebnis-oder-null.ts", "src/utils/ergebnis-oder-null.ts"],
  ["src/conversation/agent-stimme.ts", "src/elevenlabs/agent-stimme.ts"],
  ["src/conversation/elevenlabs-agent-config.ts", "src/elevenlabs/elevenlabs-agent-config.ts"],
  ...NACH_NUMMERN.map((alt) => [alt, `src/nummern/${dateiname(alt)}`]),
  ["src/anrufe/ergebnis-zustand.ts", "src/elevenlabs/llm/gegenseiten-urteil.ts"],
  ["src/anrufe/turn-budget.ts", "src/begriffe/turn-budget.ts"],
  ["src/telephony/directives.ts", "src/begriffe/directives.ts"],
  ["src/telephony/registry.ts", "src/begriffe/anbieter-faehigkeiten.ts"],
  ...["ablage-bis-freigabe", "directive-synth", "store", "synth"].map((name) => [`src/tts/${name}.ts`, `src/elevenlabs/tts/${name}.ts`]),
  ...["mcp", "intern-probe-mcp"].map((name) => [`src/routes/${name}.js`, `src/mcp/routen/${name}.js`]),
  ...ZUM_SPRACHAGENTEN.map((name) => [`src/${name}`, `src/elevenlabs/${name}`]),
  ["src/llm.js", "src/elevenlabs/llm/client.js"],
];
const GEPLANTE_UMZUEGE = 84;

function eingeschaltet(einstellung) {
  const stufe = Array.isArray(einstellung) ? einstellung[0] : einstellung;
  return stufe !== undefined && stufe !== 0 && stufe !== "off";
}

function eintraege(einstellung) {
  const optionen = Array.isArray(einstellung) ? einstellung.slice(1) : [];
  return optionen
    .flatMap((option) => (option && typeof option === "object" && (option.paths || option.patterns) ? [...(option.paths ?? []), ...(option.patterns ?? [])] : [option]))
    .map((eintrag) => {
      if (!eintrag || typeof eintrag !== "object") return JSON.stringify(eintrag);
      return JSON.stringify(Object.fromEntries(Object.entries(eintrag).filter(([schluessel]) => schluessel !== "message")));
    });
}

async function regelnAm(pfad) {
  const konfiguriert = await eslint.calculateConfigForFile(resolve(WURZEL, pfad));
  return konfiguriert?.rules ?? {};
}

async function verloreneRegeln(alt, neu) {
  const regelnAlt = await regelnAm(alt);
  const regelnNeu = await regelnAm(neu);
  const verloren = [];
  for (const [regel, einstellung] of Object.entries(regelnAlt)) {
    if (!eingeschaltet(einstellung)) continue;
    if (!eingeschaltet(regelnNeu[regel])) {
      verloren.push(`${regel} (ganze Regel)`);
      continue;
    }
    if (!EINTRAGS_REGELN.includes(regel)) continue;
    const neueEintraege = new Set(eintraege(regelnNeu[regel]));
    for (const eintrag of eintraege(einstellung)) if (!neueEintraege.has(eintrag)) verloren.push(`${regel}: ${eintrag}`);
  }
  return verloren;
}

test("anrufe-umzug-behaelt-lint-regeln: die Liste nennt alle 84 geplanten Umzüge, jeden alten Pfad einmal", () => {
  assert.equal(UMZUEGE.length, GEPLANTE_UMZUEGE);
  assert.equal(new Set(UMZUEGE.map(([alt]) => alt)).size, GEPLANTE_UMZUEGE);
  assert.equal(new Set(UMZUEGE.map(([, neu]) => neu)).size, GEPLANTE_UMZUEGE);
});

test("anrufe-umzug-behaelt-lint-regeln: am neuen Pfad gilt jede Regel und jeder Sperreintrag des alten Pfads", async () => {
  const befunde = [];
  for (const [alt, neu] of UMZUEGE) {
    for (const verloren of await verloreneRegeln(alt, neu)) befunde.push(`${alt} → ${neu}: ${verloren}`);
  }
  assert.deepEqual(befunde, [], `Am Zielort sollen alle ESLint-Regeln des alten Pfads gelten, schon vor dem Umzug:\n${befunde.join("\n")}`);
});

const SZENARIEN = [
  ["src/telephony/fristen-lauf.js", "src/anrufe/fristen-lauf.js", "export const jetzt = () => Date.now();\n"],
  ["src/telephony/fristen-lauf.js", "src/anrufe/fristen-lauf.js", "const offen = new Map();\nexport const merke = (schluessel) => offen.set(schluessel, 1);\n"],
  ["src/routes/api-calls.js", "src/anrufe/routen/api-calls.js", "export const jetzt = () => Date.now();\n"],
  ["src/telephony/failure-reason.js", "src/begriffe/failure-reason.js", "const GRUENDE = new Set([\"a\"]);\nexport const bekannt = (grund) => GRUENDE.has(grund);\n"],
  ["src/conversation/agent-stimme.js", "src/elevenlabs/agent-stimme.js", "export const dauer = () => process.hrtime.bigint();\n"],
];

async function regelIds(pfad, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, pfad) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), [], pfad);
  return new Set(ergebnis.messages.map((meldung) => meldung.ruleId));
}

test("anrufe-umzug-behaelt-lint-regeln: Uhr oder Sammlung auf Modulebene am Zielort meldet ESLint wie heute am alten Ort", async () => {
  for (const [alt, neu, quelltext] of SZENARIEN) {
    const amAltenOrt = await regelIds(alt, quelltext);
    const amNeuenOrt = await regelIds(neu, quelltext);
    const fehlend = [...amAltenOrt].filter((regel) => !amNeuenOrt.has(regel));
    assert.ok(amAltenOrt.size > 0, `${alt} soll heute einen Befund melden:\n${quelltext}`);
    assert.deepEqual(fehlend, [], `${neu} soll dieselben Befunde melden wie ${alt}:\n${quelltext}`);
  }
});

const SAMMLUNGS_REGEL = "hermes/modulweite-sammlung";
const LEERER_BESTAND = "tools/basis/kein-bestand-fuer-den-umzugstest.json";

test("anrufe-umzug-behaelt-lint-regeln: keine umziehende Datei hat eine Map oder ein Set auf Modulebene, auch nicht im Bestand", async () => {
  const geprueft = UMZUEGE.map(([alt, neu]) => (existsSync(resolve(WURZEL, alt)) ? alt : neu));
  const pruefer = new ESLint({
    cwd: WURZEL,
    overrideConfig: { files: geprueft, rules: { [SAMMLUNGS_REGEL]: ["error", { bestand: LEERER_BESTAND }] } },
  });
  const ergebnisse = await pruefer.lintFiles(geprueft.map((pfad) => resolve(WURZEL, pfad)));
  const befunde = ergebnisse.flatMap((ergebnis) =>
    ergebnis.messages.filter((meldung) => meldung.ruleId === SAMMLUNGS_REGEL).map((meldung) => `${ergebnis.filePath.slice(WURZEL.length + 1)}:${meldung.line}`),
  );
  assert.deepEqual(befunde, [], `Am Zielort gilt die Regel ohne Bestand; die Dateien sollen keine modulweite Sammlung mehr haben:\n${befunde.join("\n")}`);
});
