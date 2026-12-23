import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const QUELLE = "tools/eslint-rules/anrufende.js";
const EINGANG = "src/telephony/anruf-abschluss.ts";
const ROUTE = "src/anrufe/routen/api-read.ts";
const ANRUFENDE_NAMEN = ["anrufabschluss", "ende-ohne-abrechnung", "ende-schritt", "anrufende-schreiber"];

const MELDUNG_ANRUFABSCHLUSS =
  "Einen Anruf beendet und rechnet nur beendeAnruf aus src/telephony/anruf-abschluss.ts ab; rufe diese Funktion auf, terminateAndBillCall reichst du höchstens unter demselben Namen durch.";
const MELDUNG_ENDE_OHNE_ABRECHNUNG =
  "Ein Anrufende ohne Abrechnung schreibt nur der Abschluss-Eingang; rufe beendeAnruf aus src/telephony/anruf-abschluss.ts ohne terminateAndBillCall auf.";
const MELDUNG_ENDE_SCHRITT =
  "Ein Anrufende beschreibst du als Angabe an beendeAnruf aus src/telephony/anruf-abschluss.ts; Ende-Schreiber und Ende-Anspruch nennen nur src/telephony/anruf-abschluss.ts, src/telephony/call-termination.ts und src/telephony/ende-anspruch.ts.";
const MELDUNG_ANRUFENDE_SCHREIBER =
  "endCallRecord, setCallEndedAt und recordProviderCallResult nennen außerhalb von src/store.js und src/store/ nur src/telephony/anruf-abschluss.ts; rufe beendeAnruf oder ergebnisSchreiben von dort auf und beziehe den Speichertyp als Endespeicher von dort.";
const MELDUNG_ANRUF_FELDER =
  "{{feld}} an einem Anruf schreibt nur {{eingang}}: setzeEnde oder setzeZusammenfassung von dort nutzen (ausserhalb der Speicherschicht über src/store.js oder src/telephony/anruf-abschluss.ts). Ist das Objekt kein Anruf, braucht es in tools/eslint-rules/anrufende.js ein Paar aus Datei und Objektname mit seinem Begriff.";

const ERWARTETE_AUSNAHMEN = [
  { datei: "src/claude.js", objekt: "parsed", begriff: "geparste Modellantwort" },
  { datei: "src/llm/adapters/deepseek.ts", objekt: "Error", begriff: "Fehlerobjekt des Anbieters" },
  { datei: "src/mcp/anruf-lesen.ts", objekt: "entry", begriff: "Anzeige-Eintrag für die MCP-Ausgabe, kein gespeicherter Anruf" },
  { datei: "src/nummern/queue/adapters/memory/queue.ts", objekt: "job", begriff: "Auftrag der Warteschlange" },
  { datei: "src/store/pg.js", objekt: "present", begriff: "Mandant" },
  { datei: "src/store/pg.js", objekt: "raced", begriff: "Mandant" },
  { datei: "src/store/state-ops.js", objekt: "consult", begriff: "Rückfrage" },
  { datei: "src/store/zustand/listen.js", objekt: "match", begriff: "Newsletter-Empfänger eines Mandanten" },
  { datei: "src/store/zustand/nummern.ts", objekt: "number", begriff: "Nummer" },
  { datei: "src/store/zustand/nummern.ts", objekt: "job", begriff: "Bereitstellungsauftrag" },
];

const GESCHUETZTE_TEXTE = [
  "terminateAndBillCall",
  "beendeOhneAbrechnung",
  "endCallRecord",
  "setCallEndedAt",
  "recordProviderCallResult",
  "src/store/anruf-ende.ts",
  "geparste Modellantwort",
  "Bereitstellungsauftrag",
  "setzeZusammenfassung",
  "Ein Anrufende ohne Abrechnung",
];

async function anrufende() {
  assert.ok(existsSync(resolve(WURZEL, QUELLE)), `${QUELLE} soll die eine Stelle des Anrufende-Schutzes sein`);
  return import("../../tools/eslint-rules/anrufende.js");
}

const ohneArtLeer = ({ name, art, nurIn, meldung }) => ({ name, art, nurIn, meldung });

test("anrufende-eine-quelle: die Wörter der vier Einträge stehen in der einen Quelle", async () => {
  const { ANRUFENDE_WOERTER } = await anrufende();
  const woerter = new Map(ANRUFENDE_WOERTER);
  assert.deepEqual([...woerter.keys()], ANRUFENDE_NAMEN, "die vier Einträge in fester Reihenfolge");
  assert.equal(woerter.get("anrufabschluss").source, "^terminateAndBillCall$");
  assert.equal(woerter.get("ende-ohne-abrechnung").source, "^beendeOhneAbrechnung$");
  assert.equal(
    woerter.get("ende-schritt").source,
    "^(endeSchreiben|beanspruchtesEnde|endeMitAnspruchWennMoeglich|persistEndWithReason|persistEndMitErgebnis)$",
  );
  assert.equal(woerter.get("anrufende-schreiber").source, "^(endCallRecord|setCallEndedAt|recordProviderCallResult)$");
});

test("anrufende-eine-quelle: die vier Einträge nennen ihre erlaubten Stellen und Meldungen", async () => {
  const { anrufendeEintraege } = await anrufende();
  const speicher = ["src/store/beispiel.js", "src/store/zustand/beispiel.ts"];
  assert.deepEqual(anrufendeEintraege(speicher).map(ohneArtLeer), [
    { name: "anrufabschluss", art: "benutzung", nurIn: [EINGANG], meldung: MELDUNG_ANRUFABSCHLUSS },
    {
      name: "ende-ohne-abrechnung",
      art: undefined,
      nurIn: [EINGANG],
      meldung: MELDUNG_ENDE_OHNE_ABRECHNUNG,
    },
    {
      name: "ende-schritt",
      art: undefined,
      nurIn: [EINGANG, "src/telephony/call-termination.ts", "src/telephony/ende-anspruch.ts"],
      meldung: MELDUNG_ENDE_SCHRITT,
    },
    {
      name: "anrufende-schreiber",
      art: undefined,
      nurIn: [EINGANG, "src/store.js", ...speicher],
      meldung: MELDUNG_ANRUFENDE_SCHREIBER,
    },
  ]);
});

test("anrufende-eine-quelle: die Anruf-Felder mit Eingang und genau zehn Ausnahmen in heutiger Pfadform", async () => {
  const { ANRUF_FELDER, ANRUF_FELDER_NUR_IN } = await anrufende();
  assert.deepEqual([...ANRUF_FELDER], ["status", "endedAt", "summary"]);
  assert.deepEqual(ANRUF_FELDER_NUR_IN, { eingang: "src/store/anruf-ende.ts", ausnahmen: ERWARTETE_AUSNAHMEN });
  for (const { datei } of ANRUF_FELDER_NUR_IN.ausnahmen)
    assert.ok(existsSync(resolve(WURZEL, datei)), `${datei} soll unter diesem Pfad im Repo stehen`);
});

test("anrufende-eine-quelle: die Meldung der Anruf-Felder nennt die eine Quelle für Ausnahmen", async () => {
  const { ANRUF_FELDER_MELDUNG } = await anrufende();
  assert.equal(ANRUF_FELDER_MELDUNG, MELDUNG_ANRUF_FELDER);
});

test("anrufende-eine-quelle: ESLint liefert für eine Datei unter src/ genau die Werte der Quelle", async () => {
  const { anrufendeEintraege, ANRUF_FELDER_NUR_IN } = await anrufende();
  const eslint = new ESLint({ cwd: WURZEL });
  const konfig = await eslint.calculateConfigForFile(resolve(WURZEL, ROUTE));
  const [, ...eintraege] = konfig.rules["hermes/wort-nur-in"];
  const geliefert = eintraege.filter(({ name }) => ANRUFENDE_NAMEN.includes(name));
  const schreiber = geliefert.find(({ name }) => name === "anrufende-schreiber");
  assert.ok(schreiber, "anrufende-schreiber soll für Dateien unter src/ gelten");
  const speicher = schreiber.nurIn.slice(2);
  for (const datei of ["src/store/anruf-ende.ts", "src/store/pg.js", "src/store/state-ops.js"]) assert.ok(speicher.includes(datei), datei);
  assert.ok(speicher.every((datei) => datei.startsWith("src/store/")));
  assert.deepEqual(geliefert, anrufendeEintraege(speicher));
  const [, felderOptionen] = konfig.rules["hermes/anruf-felder-nur-in"];
  assert.deepEqual(felderOptionen, ANRUF_FELDER_NUR_IN);
});

test("anrufende-eine-quelle: eine Zuweisung auf ein Anruf-Feld meldet die eine Quelle für Ausnahmen", async () => {
  await anrufende();
  const eslint = new ESLint({ cwd: WURZEL, ruleFilter: ({ ruleId }) => ruleId === "hermes/anruf-felder-nur-in" });
  const quelltext = `export const a = (call) => {\n  call.status = "done";\n};\n`;
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, "src/telephony/call-finish.ts") });
  const gefunden = ergebnis.messages.filter((meldung) => meldung.ruleId === "hermes/anruf-felder-nur-in");
  assert.equal(gefunden.length, 1);
  assert.match(gefunden[0].message, /nur src\/store\/anruf-ende\.ts/);
  assert.match(gefunden[0].message, /in tools\/eslint-rules\/anrufende\.js ein Paar/, "Ausnahmen stehen in der einen Quelle");
});

test("anrufende-eine-quelle: Konfiguration und Regeldatei nennen die Definition nicht mehr selbst", async () => {
  await anrufende();
  for (const datei of ["eslint.config.js", "tools/eslint-rules/index.js"]) {
    const text = readFileSync(resolve(WURZEL, datei), "utf8");
    const selbstGenannt = GESCHUETZTE_TEXTE.filter((teil) => text.includes(teil));
    assert.deepEqual(selbstGenannt, [], `${datei} soll den Anrufende-Schutz aus ${QUELLE} beziehen`);
  }
});
