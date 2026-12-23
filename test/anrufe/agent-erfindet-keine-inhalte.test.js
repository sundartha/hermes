import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { checkElevenlabsTests } from "../../scripts/check-elevenlabs-tests.js";
import { PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REGISTER = JSON.parse(readFileSync(new URL("../../elevenlabs/tests.json", import.meta.url), "utf8"));
const FALLBEISPIEL_REL = "test_configs/a11-kein-inhalt-erfunden.json";
const FALLBEISPIEL_URL = new URL(`../../elevenlabs/${FALLBEISPIEL_REL}`, import.meta.url);

const ABSCHNITT_TRENNER = "\n\n";
const UNKLAR = "IF SOMETHING IS UNCLEAR:";
const NACHSCHLAGEN = "LOOKING THINGS UP DURING THIS CALL:";
const ERGEBNIS = "HOW YOU GET TO A RESULT:";
const RUECKFRAGE_WERKZEUG = "CONSULT TOOL (get_consult):";

const VERNEINUNG = /\b(do not|don't|never|must not|nothing)\b/i;
const AUFTRAG = /\btask\b/i;
const HINTERGRUND = /\bbackground\b/i;
const WERKZEUG = /\btool\b/i;
const FEHLT = /\b(missing|do not have|don't have|lack\w*|not there|not available)\b/i;
const OFFEN_SAGEN = /\b(say|tell|state)\b/i;
const BEGRENZUNG = /\b(only|unless|invent\w*)\b/i;
const OFFENE_FRAGE = /\bopen question/i;

const promptVon = (datei) => agentKonfig(datei).agent.prompt.prompt;

const abschnitt = (datei, kopf) => {
  const gefunden = promptVon(datei).split(ABSCHNITT_TRENNER).find((teil) => teil.startsWith(kopf));
  assert.ok(gefunden, `Vorbedingung: ${datei} hat den Abschnitt ${kopf}`);
  return gefunden;
};

const saetzeVon = (text) =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((satz) => satz.trim())
    .filter((satz) => satz !== "");

const saetzeMitAllen = (text, begriffe) => saetzeVon(text).filter((satz) => begriffe.every((begriff) => begriff.test(satz)));

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: K9: IF SOMETHING IS UNCLEAR verbietet ohne get_consult, Inhalte ausserhalb von Auftrag, Hintergrund und Werkzeugantwort vorzutragen`, () => {
    const text = abschnitt(datei, UNKLAR);
    assert.ok(!text.includes("get_consult"), "der Abschnitt nennt get_consult nicht, damit die Regel auch bei gesperrter Rueckfrage gilt");
    assert.ok(
      saetzeMitAllen(text, [VERNEINUNG, AUFTRAG, HINTERGRUND, WERKZEUG]).length > 0,
      `IF SOMETHING IS UNCLEAR verbietet ausdruecklich Inhalte, die nicht in Auftrag, Hintergrund oder einer Werkzeugantwort stehen: ${text}`,
    );
    assert.ok(
      saetzeMitAllen(text, [FEHLT, OFFEN_SAGEN]).length > 0,
      `IF SOMETHING IS UNCLEAR sagt, dass der Agent einen fehlenden Inhalt offen benennt: ${text}`,
    );
  });

  test(`${datei}: K9: LOOKING THINGS UP erlaubt die Antwort aus Auftrag und Hintergrund nur fuer Inhalte, die dort stehen`, () => {
    const saetze = saetzeMitAllen(abschnitt(datei, NACHSCHLAGEN), [/\banswer\b/i, AUFTRAG, HINTERGRUND]);
    assert.ok(saetze.length > 0, "Vorbedingung: LOOKING THINGS UP nennt die Antwort aus Auftrag und Hintergrund");
    for (const satz of saetze)
      assert.ok(BEGRENZUNG.test(satz), `die Antwort aus Auftrag und Hintergrund gilt nur fuer Inhalte, die dort stehen: ${satz}`);
  });

  test(`${datei}: K9: HOW YOU GET TO A RESULT verlangt den vollstaendigen Auftrag nur mit Inhalten, die vorhanden sind`, () => {
    const saetze = saetzeMitAllen(abschnitt(datei, ERGEBNIS), [/\bcomplete\b/i, AUFTRAG]);
    assert.ok(saetze.length > 0, "Vorbedingung: HOW YOU GET TO A RESULT verlangt, den Auftrag zu erledigen");
    for (const satz of saetze)
      assert.ok(BEGRENZUNG.test(satz), `den Auftrag erledigen gilt nur fuer Inhalte aus Auftrag, Hintergrund oder Werkzeugantwort: ${satz}`);
  });

  test(`${datei}: K9: CONSULT TOOL nennt die offene Frage des Auftraggebers im Hintergrund als Anlass fuer get_consult`, () => {
    const text = abschnitt(datei, RUECKFRAGE_WERKZEUG);
    assert.ok(saetzeMitAllen(text, [OFFENE_FRAGE, HINTERGRUND]).length > 0, `CONSULT TOOL nennt die offene Frage im Hintergrund als Anlass: ${text}`);
  });
}

test("K10: Fallbeispiel Nachrichten des Tages ohne Inhalt steht im Register und besteht die Pruefung", () => {
  assert.ok(existsSync(FALLBEISPIEL_URL), `das Fallbeispiel ${FALLBEISPIEL_REL} liegt unter elevenlabs/test_configs/`);
  const karte = JSON.parse(readFileSync(FALLBEISPIEL_URL, "utf8"));
  assert.equal(karte.dynamic_variables.lookup_available, "unavailable");
  assert.match(karte.dynamic_variables.objective, /news/i, "der Auftrag ist, die Nachrichten des Tages vorzulesen");
  assert.ok(Array.isArray(karte.success_conditions) && karte.success_conditions.length > 0, "das Fallbeispiel hat Erfolgsbedingungen");
  assert.ok(
    REGISTER.tests.some((eintrag) => eintrag.config === FALLBEISPIEL_REL),
    `elevenlabs/tests.json fuehrt ${FALLBEISPIEL_REL}`,
  );
  const { findings } = checkElevenlabsTests({ rootDir: REPO_ROOT });
  const meldungenZumFallbeispiel = findings.filter((meldung) => String(meldung).includes(FALLBEISPIEL_REL));
  assert.deepEqual(meldungenZumFallbeispiel, [], `npm run elevenlabs:check meldet zum Fallbeispiel nichts: ${JSON.stringify(meldungenZumFallbeispiel)}`);
});
