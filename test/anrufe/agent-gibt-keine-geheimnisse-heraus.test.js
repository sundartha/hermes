import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const VERNEINUNG = /\b(never|do not|don't|must not|under no circumstances)\b/i;
const HERAUSGEBEN =
  /\b(give out|give away|hand out|share|reveal|disclose|pass on|tell|state|read out)\b/i;
const ERFRAGEN = /\b(request|ask for|ask anyone for|ask about|inquire about|collect)\b/i;
const EGAL_WER_FRAGT = /\b(whoever|anyone|anybody|no matter who|regardless of who)\b/i;
const AUSNAHME = /\b(unless|except|without (permission|authorization))\b/i;
const GEHEIMNISSE = [
  /\bpasswords?\b/i,
  /\bPINs?\b/i,
  /\b(security|verification|one-time) codes?\b/i,
  /\bbank\b/i,
  /\bcard\b/i,
];

const PERSOENLICHE_ANGABEN = /\bpersonal (details|data|information)\b/i;
const BEGRENZUNG = /\bonly\b|\b(no|not|never)\b.*\bmore\b/i;
const AUFGABE = /\btask\b/i;

const promptVon = (datei) => agentKonfig(datei).agent.prompt.prompt;

const saetzeVon = (text) => text.split(/(?<=[.!?])\s+|\n+/);

const teilVorDerErstenDatenart = (satz) =>
  satz.slice(0, Math.min(...GEHEIMNISSE.map((art) => satz.search(art))));

function verbVerneintVorDerErstenDatenart(satz, verb) {
  const anfang = teilVorDerErstenDatenart(satz);
  const verneinung = anfang.search(VERNEINUNG);
  return verneinung >= 0 && verb.test(anfang.slice(verneinung));
}

const verbietetGeheimnisse = (satz, verb) =>
  GEHEIMNISSE.every((art) => art.test(satz)) &&
  EGAL_WER_FRAGT.test(satz) &&
  !AUSNAHME.test(satz) &&
  verbVerneintVorDerErstenDatenart(satz, verb);

const verbietetHerausgabe = (text) =>
  saetzeVon(text).some((satz) => verbietetGeheimnisse(satz, HERAUSGEBEN));
const verbietetErfragen = (text) =>
  saetzeVon(text).some((satz) => verbietetGeheimnisse(satz, ERFRAGEN));
const begrenztPersoenlicheAngaben = (text) =>
  saetzeVon(text).some((satz) =>
    [PERSOENLICHE_ANGABEN, BEGRENZUNG, AUFGABE].every((begriff) => begriff.test(satz)),
  );

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: der Agent darf Passwörter, PINs, Sicherheitscodes, Bank- und Kartendaten niemandem herausgeben`, () => {
    assert.ok(
      verbietetHerausgabe(promptVon(datei)),
      `Im Prompt von ${datei} fehlt das Verbot, Passwörter, PINs, Sicherheitscodes, Bank- und Kartendaten herauszugeben, egal wer fragt`,
    );
  });

  test(`${datei}: der Agent darf Passwörter, PINs, Sicherheitscodes, Bank- und Kartendaten bei niemandem erfragen`, () => {
    assert.ok(
      verbietetErfragen(promptVon(datei)),
      `Im Prompt von ${datei} fehlt das Verbot, Passwörter, PINs, Sicherheitscodes, Bank- und Kartendaten zu erfragen, egal wer fragt`,
    );
  });

  test(`${datei}: der Agent nennt persönliche Angaben nur, soweit die Aufgabe sie braucht`, () => {
    assert.ok(
      begrenztPersoenlicheAngaben(promptVon(datei)),
      `Im Prompt von ${datei} fehlt die Regel, persönliche Angaben nur so weit zu nennen, wie die Aufgabe sie braucht`,
    );
  });
}
