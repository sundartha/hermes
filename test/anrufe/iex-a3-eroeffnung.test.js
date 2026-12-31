import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EROEFFNUNG_DEFEKT,
  EROEFFNUNG_VARIANTE,
  inboundEroeffnungDefekte,
} from "../../src/i18n/eingang.ts";
import { LOCALES } from "../../src/i18n/locales.ts";

const OWNER_NAME = "Jonas Beispiel";
const SPRACHEN = Object.freeze(["de", "en", "fr"]);

const EROEFFNUNG_MIT_NAME = Object.freeze({
  de: "Hallo, hier ist der KI-Assistent von Jonas Beispiel. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?",
  en: "Hello, this is Jonas Beispiel's AI assistant. This call is transcribed and summarised. How can I help?",
  fr: "Bonjour, ici l'assistant IA de Jonas Beispiel. Cet appel est transcrit et résumé. Comment puis-je aider ?",
});

const EROEFFNUNG_OHNE_NAME = Object.freeze({
  de: "Hallo, hier ist ein KI-Assistent. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?",
  en: "Hello, this is an AI assistant. This call is transcribed and summarised. How can I help?",
  fr: "Bonjour, ici un assistant IA. Cet appel est transcrit et résumé. Comment puis-je aider ?",
});

const NAME_MIT_RAND = `  ${OWNER_NAME}  `;
const OHNE_NAMEN = Object.freeze(["", "   ", null, undefined]);
const NAMEN_ALLER_FORMEN = Object.freeze([OWNER_NAME, "", "  "]);
const NICHT_STRINGS = Object.freeze([null, undefined, Number.NaN, Object.freeze({})]);

test("IEX-A3-1: Wortlaut (Owner-Entscheidung 9) byte-genau je Sprache, mit und ohne Namen", () => {
  for (const sprache of SPRACHEN) {
    const bundle = LOCALES[sprache];
    assert.equal(bundle.inboundEroeffnung(OWNER_NAME), EROEFFNUNG_MIT_NAME[sprache], sprache);
    assert.equal(bundle.inboundEroeffnung(NAME_MIT_RAND), EROEFFNUNG_MIT_NAME[sprache], `${sprache} Rand`);
    for (const ohne of OHNE_NAMEN)
      assert.equal(bundle.inboundEroeffnung(ohne), EROEFFNUNG_OHNE_NAME[sprache], `${sprache} ${JSON.stringify(ohne)}`);
  }
});

const DE = LOCALES.de;
const defekteFuer = ({ text, bundle = DE, ownerName = OWNER_NAME }) =>
  inboundEroeffnungDefekte({ text, bundle, ownerName, variante: EROEFFNUNG_VARIANTE.FREMD });

test("IEX-A3-3: Riegel-Tabelle - echte Eroeffnung sicher, (a) bis (d) je genau ihr Defekt, Nicht-String fail-closed", () => {
  for (const sprache of SPRACHEN)
    for (const ownerName of NAMEN_ALLER_FORMEN) {
      const bundle = LOCALES[sprache];
      assert.deepEqual(defekteFuer({ text: bundle.inboundEroeffnung(ownerName), bundle, ownerName }), [], `${sprache} ${JSON.stringify(ownerName)}`);
    }

  assert.deepEqual(defekteFuer({ text: DE.inboundEroeffnung("Anna"), ownerName: "Jonas" }), [EROEFFNUNG_DEFEKT.NAMENSSATZ_FEHLT]);

  const umformuliert = DE.inboundEroeffnung(OWNER_NAME).replace("zusammengefasst", "gespeichert");
  assert.deepEqual(defekteFuer({ text: umformuliert }), [EROEFFNUNG_DEFEKT.HINWEIS_WORTLAUT_FEHLT]);

  const ohneTranskription = { ...DE, inboundHinweisSatz: "Hier spricht eine KI." };
  const textOhneTranskription = `${ohneTranskription.inboundGrussSatz(OWNER_NAME)} ${ohneTranskription.inboundHinweisSatz} Wie kann ich helfen?`;
  assert.deepEqual(defekteFuer({ text: textOhneTranskription, bundle: ohneTranskription }), [EROEFFNUNG_DEFEKT.HINWEIS_MERKMALE_FEHLEN]);

  const platzhalterName = "Jonas {{x}}";
  assert.deepEqual(defekteFuer({ text: DE.inboundEroeffnung(platzhalterName), ownerName: platzhalterName }), [EROEFFNUNG_DEFEKT.PLATZHALTER]);

  for (const text of NICHT_STRINGS)
    assert.deepEqual(
      defekteFuer({ text }),
      [EROEFFNUNG_DEFEKT.NAMENSSATZ_FEHLT, EROEFFNUNG_DEFEKT.HINWEIS_WORTLAUT_FEHLT, EROEFFNUNG_DEFEKT.HINWEIS_MERKMALE_FEHLEN],
      String(text),
    );
});

const KEIN_TEXT = Object.freeze([null, undefined, 42, Object.freeze({})]);
const KOPF_SCHON_IM_EINDRINGLING = Object.freeze({
  inboundGrussSatz: () => "Stryker",
  inboundGrussSatzOwner: () => "Stryker",
  inboundHinweisSatz: "Stryker",
});

test("IEX-A3-3: kein Text als Eroeffnung meldet Namenssatz und Hinweis als fehlend, fuer jede Variante", () => {
  for (const text of KEIN_TEXT) {
    for (const variante of Object.values(EROEFFNUNG_VARIANTE)) {
      const defekte = inboundEroeffnungDefekte({
        text,
        bundle: KOPF_SCHON_IM_EINDRINGLING,
        ownerName: "Jonas",
        firstName: "Jonas",
        variante,
      });
      assert.ok(defekte.includes(EROEFFNUNG_DEFEKT.NAMENSSATZ_FEHLT), `${variante} ${String(text)}`);
      assert.equal(defekte.includes(EROEFFNUNG_DEFEKT.HINWEIS_WORTLAUT_FEHLT), variante === EROEFFNUNG_VARIANTE.FREMD, `${variante} ${String(text)}`);
    }
  }
});
