import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });

const EINTRAGS_REGELN = ["no-restricted-globals", "no-restricted-imports", "no-restricted-properties", "no-restricted-syntax"];
const WORT_REGEL = "hermes/wort-nur-in";

const NACH_KUNDENKONTO = ["auth", "web-auth", "workos-management", "orphan-account-reconcile", "portal-pool", "self-service", "portal-paths", "cookie-consent-log", "onboard-guard"].map(
  (name) => [`src/${name}.js`, `src/kundenkonto/${name}.js`],
);
const NACH_GEO = ["maxmind", "registry", "resolve", "stub"].map((name) => [`src/geo/${name}.ts`, `src/kundenkonto/geo/${name}.ts`]);
const NACH_ROUTEN = [
  ["src/self-service-routes.js", "src/kundenkonto/routen/self-service-routes.js"],
  ["src/routes/api-onboard.js", "src/kundenkonto/routen/api-onboard.js"],
];

const UMZUEGE = [
  ...NACH_KUNDENKONTO,
  ["src/wiring/session-aufbewahrung.ts", "src/kundenkonto/session-aufbewahrung.ts"],
  ["src/routes/_tenant.js", "src/kundenkonto/request-tenant.js"],
  ...NACH_GEO,
  ...NACH_ROUTEN,
];
const GEPLANTE_UMZUEGE = 17;

const ROUTEN_REGELN_DAZU = new Set(NACH_ROUTEN.map(([, neu]) => neu));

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

test("kundenkonto-umzug-behaelt-lint-regeln: die Liste nennt alle 17 geplanten Umzüge, jeden alten und neuen Pfad einmal", () => {
  assert.equal(UMZUEGE.length, GEPLANTE_UMZUEGE);
  assert.equal(new Set(UMZUEGE.map(([alt]) => alt)).size, GEPLANTE_UMZUEGE);
  assert.equal(new Set(UMZUEGE.map(([, neu]) => neu)).size, GEPLANTE_UMZUEGE);
});

test("kundenkonto-umzug-behaelt-lint-regeln: die Dateien des Kundenkontos liegen am neuen Ort, am alten liegt nichts mehr", () => {
  const fehlend = UMZUEGE.filter(([, neu]) => !existsSync(resolve(WURZEL, neu))).map(([, neu]) => neu);
  const geblieben = [...UMZUEGE.map(([alt]) => alt), "src/request-tenant.js"].filter((alt) => existsSync(resolve(WURZEL, alt)));
  assert.deepEqual(fehlend, [], `Diese Dateien fehlen unter src/kundenkonto/:\n${fehlend.join("\n")}`);
  assert.deepEqual(geblieben, [], `Am alten Ort soll keine Datei und keine Weiterleitung bleiben:\n${geblieben.join("\n")}`);
  assert.equal(existsSync(resolve(WURZEL, "src/geo")), false, "src/geo/ gibt es nach dem Umzug nicht mehr");
});

test("kundenkonto-umzug-behaelt-lint-regeln: am neuen Pfad gilt jede Regel und jeder Sperreintrag des alten Pfads", async () => {
  const befunde = [];
  for (const [alt, neu] of UMZUEGE) {
    for (const verloren of await verloreneRegeln(alt, neu)) befunde.push(`${alt} → ${neu}: ${verloren}`);
  }
  assert.deepEqual(befunde, [], `Am Zielort sollen alle ESLint-Regeln des alten Pfads gelten:\n${befunde.join("\n")}`);
});

test("kundenkonto-umzug-behaelt-lint-regeln: am neuen Ort der beiden Routen gelten die Routenregeln wie für api-onboard heute", async () => {
  const heute = await regelnAm("src/routes/api-onboard.js");
  const fehlend = [];
  for (const neu of ROUTEN_REGELN_DAZU) {
    const dort = await regelnAm(neu);
    for (const [regel, einstellung] of Object.entries(heute)) if (eingeschaltet(einstellung) && !eingeschaltet(dort[regel])) fehlend.push(`${neu}: ${regel}`);
  }
  assert.deepEqual(fehlend, [], `Unter src/kundenkonto/routen/ sollen dieselben Regeln gelten wie unter src/routes/:\n${fehlend.join("\n")}`);
});

const ERLAUBTE_WORTE = [
  ["src/kundenkonto/web-auth.js", "kein-anrufzeit-gate"],
  ["src/kundenkonto/geo/resolve.ts", "kein-anrufzeit-gate"],
  ["src/kundenkonto/routen/self-service-routes.js", "anrufsprache"],
];

test("kundenkonto-umzug-behaelt-lint-regeln: Zeitzone in web-auth und geo/resolve und Anrufsprache in self-service-routes bleiben am neuen Ort erlaubt", async () => {
  const befunde = [];
  for (const [pfad, wort] of ERLAUBTE_WORTE) {
    assert.ok(existsSync(resolve(WURZEL, pfad)), `${pfad} liegt nach dem Umzug dort`);
    const [ergebnis] = await eslint.lintFiles([resolve(WURZEL, pfad)]);
    for (const meldung of ergebnis.messages) if (meldung.ruleId === WORT_REGEL && meldung.message.startsWith(`${wort}:`)) befunde.push(`${pfad}:${meldung.line} ${wort}`);
  }
  assert.deepEqual(befunde, [], `Die Ausnahme in eslint.config.js soll am neuen Pfad gelten:\n${befunde.join("\n")}`);
});

const FREMDE_ZUGRIFFE = [
  ["src/kundenkonto/fremd.js", "export const zone = (mandant) => mandant.timezone;\n", "kein-anrufzeit-gate"],
  ["src/kundenkonto/routen/fremd.js", "export const zone = (mandant) => mandant.timezone;\n", "kein-anrufzeit-gate"],
  ["src/kundenkonto/fremd.js", "export const sprache = (mandant) => localeFor(mandant);\n", "anrufsprache"],
  ["src/kundenkonto/routen/fremd.js", "export const sprache = (mandant) => localeFor(mandant);\n", "anrufsprache"],
];

test("kundenkonto-umzug-behaelt-lint-regeln: Zeitzone oder Anrufsprache in einer anderen Datei des Kundenkontos meldet ESLint weiter", async () => {
  for (const [pfad, quelltext, wort] of FREMDE_ZUGRIFFE) {
    const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, pfad) });
    const treffer = ergebnis.messages.some((meldung) => meldung.ruleId === WORT_REGEL && meldung.message.startsWith(`${wort}:`));
    assert.ok(treffer, `${pfad} soll ${wort} melden:\n${quelltext}`);
  }
});
