import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

const ANGENOMMEN = [
  { eingabe: "es", gespeichert: "es" },
  { eingabe: "ES", gespeichert: "es" },
  { eingabe: " es ", gespeichert: "es" },
  { eingabe: "pt-BR", gespeichert: "pt-br" },
  { eingabe: "en-ab", gespeichert: "en-ab" },
  { eingabe: "fil", gespeichert: "fil" },
  { eingabe: "zh-hans123", gespeichert: "zh-hans123" },
];
const FORMFEHLER = ["zz9", "x", "deutsch bitte", "de_DE!", "de-", "abcd", "en-x", "zh-hans12345", 42];

describe("Startsprache frei wählbar über POST /api/calls", () => {
  const mandanten = vorspannMandanten({ kennung: "frei_waehlbar", anzahl: ANGENOMMEN.length + FORMFEHLER.length, angaben: { ownerName: "Erika Beispiel" } });
  let srv;

  before(async () => {
    srv = await starteHermesAufPglite({
      env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env },
      seed: seedState(mandanten.saat),
    });
  });

  after(() => srv?.stop());

  async function rufeAn(language) {
    const kunde = mandanten.naechster();
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...kunde.kopf },
      body: JSON.stringify({
        to: TELNYX_TEST_PEER_NUMBER,
        objective: "Termin vereinbaren",
        opening_sentence: "Es geht um Folgendes: Termin vereinbaren.",
        language,
      }),
    });
    const { numbers } = mandanten.saat;
    const { e164 } = numbers.find(({ tenantId }) => tenantId === kunde.id);
    return {
      status: antwort.status,
      koerper: await antwort.json(),
      anrufe: (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === kunde.id),
      wahlen: srv.vorspannAttrappe.waehlaufrufe.filter(({ from }) => from === e164),
    };
  }

  for (const { eingabe, gespeichert } of ANGENOMMEN)
    it(`${JSON.stringify(eingabe)} wird angenommen, der Anruf trägt ${gespeichert}`, async () => {
      const { status, koerper, anrufe, wahlen } = await rufeAn(eingabe);
      assert.equal(status, HTTP_OK, JSON.stringify(koerper));
      assert.deepEqual(anrufe.map(({ language }) => language), [gespeichert]);
      assert.equal(wahlen.length, 1, "der Angerufene wird genau einmal gewählt");
    });

  for (const eingabe of FORMFEHLER)
    it(`${JSON.stringify(eingabe)} ist ein Formfehler: 400, kein Anruf, keine Wahl`, async () => {
      const { status, koerper, anrufe, wahlen } = await rufeAn(eingabe);
      assert.equal(status, HTTP_BAD_REQUEST, JSON.stringify(koerper));
      assert.equal(koerper.code, "invalid_language");
      assert.equal(koerper.supported, undefined, "jede wohlgeformte Sprache ist erlaubt, es gibt keine Liste");
      assert.equal(anrufe.length, 0, "kein Anruf angelegt");
      assert.equal(wahlen.length, 0, "niemand wird gewählt");
    });
});
