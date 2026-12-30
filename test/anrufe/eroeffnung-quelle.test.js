import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const AUFTRAGGEBER = "Jonas Beispiel";
const PLATZHALTER = "{{x}}";

const SPRACHEN = [
  { sprache: "de", ziel: "+4915112345678", auftrag: "Termin vereinbaren", vorname: "Mika", kiHinweis: /KI-Assistent/, ohneVorname: /meinen Auftraggeber/ },
  { sprache: "en", ziel: "+447400123456", auftrag: "arrange an appointment", vorname: "Robin", kiHinweis: /AI assistant/, ohneVorname: /the person I represent/ },
  { sprache: "fr", ziel: "+33612345678", auftrag: "prendre rendez-vous", vorname: "Camille", kiHinweis: /assistant IA/, ohneVorname: /mon mandant/ },
];
const SCHLUSSZEICHEN = { ...SPRACHEN[0], auftrag: "Termin vereinbaren!!", vorname: "Toni" };

const VORNAMEN = [...SPRACHEN.flatMap(({ vorname }) => [vorname, PLATZHALTER]), SCHLUSSZEICHEN.vorname];

describe("Eröffnung an Dritte: Anlass, KI im Namen des Auftraggebers, für wen zusammengefasst wird", () => {
  const mandanten = vorspannMandanten({ kennung: "eroeffnung", anzahl: VORNAMEN.length, angaben: { ownerName: AUFTRAGGEBER } });
  const tenants = mandanten.saat.tenants.map((mandant, index) => ({ ...mandant, firstName: VORNAMEN[index] }));
  let srv;

  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env },
      seed: seedState({ ...mandanten.saat, tenants }),
    });
  });

  after(() => srv?.stop());

  async function eroeffnung(t, { sprache, ziel, auftrag }, vorname) {
    const kunde = mandanten.naechster();
    assert.equal(tenants.find(({ id }) => id === kunde.id).firstName, vorname, "Vorbedingung: der Kunde dieses Falls hat diesen Vornamen");
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...kunde.kopf },
      body: JSON.stringify({ to: ziel, objective: auftrag, opening_sentence: satzAusAuftrag(auftrag, sprache), language: sprache }),
    });
    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, text);
    const inhalt = await initInhaltAufTestdatenbank(srv, { callId: JSON.parse(text).callId, signal: t.signal });
    return { gesagt: inhalt.dynamic_variables.eroeffnung_gesagt, anlass: inhalt.dynamic_variables.opening_line, agent: inhalt.conversation_config_override.agent };
  }

  function pruefeOffenlegung(gesagt, { auftrag, kiHinweis }) {
    assert.ok(gesagt.includes(auftrag), `nennt den Anlass: ${gesagt}`);
    assert.match(gesagt, kiHinweis, "nennt die KI");
    assert.ok(gesagt.includes(AUFTRAGGEBER), `nennt den Auftraggeber: ${gesagt}`);
  }

  for (const fall of SPRACHEN) {
    it(`${fall.sprache}: nennt Anlass, KI und Auftraggeber und fasst für den Vornamen zusammen`, async (t) => {
      const { gesagt, anlass, agent } = await eroeffnung(t, fall, fall.vorname);
      pruefeOffenlegung(gesagt, fall);
      assert.ok(gesagt.includes(fall.vorname), `fasst für ${fall.vorname} zusammen: ${gesagt}`);
      assert.ok(anlass.includes(fall.auftrag), `der Agent kennt den Anlass: ${anlass}`);
      assert.equal(agent.first_message, "", "der Agent wiederholt die schon gesprochene Eröffnung nicht");
    });

    it(`${fall.sprache}: ein Vorname mit Platzhalter wird nicht gesprochen, der Satz nennt stattdessen den Auftraggeber`, async (t) => {
      const { gesagt } = await eroeffnung(t, fall, PLATZHALTER);
      pruefeOffenlegung(gesagt, fall);
      assert.doesNotMatch(gesagt, /[{}]/, "kein Platzhalter wird gesprochen");
      assert.match(gesagt, fall.ohneVorname, "die Zusammenfassung geht an den Auftraggeber");
    });
  }

  it("mehrere Schlusszeichen des Anlasses werden nicht mitten im Satz gesprochen", async (t) => {
    const { gesagt } = await eroeffnung(t, SCHLUSSZEICHEN, SCHLUSSZEICHEN.vorname);
    pruefeOffenlegung(gesagt, SPRACHEN[0]);
    assert.doesNotMatch(gesagt, /!|vereinbaren\./, `kein Satzende zwischen Anlass und KI-Hinweis: ${gesagt}`);
  });
});
