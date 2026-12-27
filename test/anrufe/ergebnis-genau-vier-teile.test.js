import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { MIT_RUECKFRAGEN, antwortVon, ausgehendAusgewertet, eingehendAusgewertet, eintragImPosteingang, eintragInListe } from "./ergebnis-ueber-werkzeuge.js";
import { starteWelt } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;

const ZITAT = "Dienstag um 10 Uhr passt";
const GESPRAECH = [
  { role: "agent", message: "Passt Ihnen Dienstag um 10 Uhr?" },
  { role: "user", message: `Ja, ${ZITAT}.` },
];
const SCHRITT = { who: "customer", what: "Unterlagen mitbringen.", until: "2027-01-05T10:00" };
const ZUGESAGT = { kind: "agreed", text: "Der Termin steht." };
const FRUEHERE_ANGABE = "Frühere Angabe";
const FRUEHERE_FELDER_DES_MODELLS = {
  objective_achieved: true,
  outcome: FRUEHERE_ANGABE,
  next_step: FRUEHERE_ANGABE,
  commitments: [FRUEHERE_ANGABE],
  counterparty_commitments: [FRUEHERE_ANGABE],
  open_points: [FRUEHERE_ANGABE],
  facts: [FRUEHERE_ANGABE],
  evidence: [FRUEHERE_ANGABE],
  appointment: { at: "2027-01-05T10:00", confirmedBy: FRUEHERE_ANGABE },
  actionItems: [FRUEHERE_ANGABE],
};
const FRUEHER_GESPEICHERT = {
  outcome: "Termin am Dienstag.",
  commitments: [FRUEHERE_ANGABE],
  counterpartyCommitments: ["Der Termin steht."],
  openPoints: [FRUEHERE_ANGABE],
  nextStep: FRUEHERE_ANGABE,
  nextSteps: [{ type: "callback", text: "Zurückrufen.", at: "2027-01-05" }],
  facts: [FRUEHERE_ANGABE],
  evidence: [FRUEHERE_ANGABE],
  counterparty: { confirmed: true, declined: false, mailbox: false, appointment: { at: "2027-01-05T10:00", confirmedBy: FRUEHERE_ANGABE } },
};
const ENTFALLENE_FELDER = ["outcome", "commitments", "counterparty_commitments", "open_points"];

let welt;

before(async () => {
  welt = await starteWelt({ env: MIT_RUECKFRAGEN });
}, START);

after(() => welt?.stop());

for (const { fall, id, modell, result } of [
  {
    fall: "das Modell zusätzlich alle früheren Felder schickt",
    id: "call_vier_teile_mehr",
    modell: {
      ...FRUEHERE_FELDER_DES_MODELLS,
      reached: "person",
      counterparty_answer: { ...ZUGESAGT, quote: ZITAT, confirmed: true },
      next_steps: [{ ...SCHRITT, type: "appointment" }],
    },
    result: { reached: "person", counterpartyAnswer: ZUGESAGT, nextSteps: [SCHRITT] },
  },
  {
    fall: "das Modell nur die Zusammenfassung liefert",
    id: "call_vier_teile_weniger",
    modell: { next_steps: undefined },
    result: { reached: null, counterpartyAnswer: null, nextSteps: null },
  },
])
  test(`gespeichert werden genau die vier Teile (wer erreicht wurde, Zusammenfassung, Zusage oder Absage, nächste Schritte), auch wenn ${fall}`, GRENZE, async (t) => {
    await ausgehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell });
    const { rows } = await welt.srv.sql("SELECT summary, result FROM call WHERE id = $1", [id]);
    assert.deepEqual(rows, [{ summary: "Kurz.", result }]);
  });

async function lies(pfad) {
  const antwort = await abrufMitFrist(`${welt.srv.localUrl}${pfad}`);
  assert.equal(antwort.status, HTTP_OK, pfad);
  return antwort.json();
}

const ausListe = async (pfad, id) => (await lies(pfad)).calls.find((anruf) => anruf.id === id);

async function werkzeugAnsichten(id) {
  const ergebnis = await antwortVon(welt, "get_call_result", { call_id: id, language: "de" });
  const ende = await antwortVon(welt, "await_call_event", { call_id: id });
  assert.equal(ende.structuredContent.event, "done", "Vorbedingung: der Anruf ist beendet");
  return {
    get_call_result: ergebnis.structuredContent,
    "get_call_result (Text)": JSON.parse(ergebnis.content[0].text),
    await_call_event: ende.structuredContent,
    "await_call_event (Text)": JSON.parse(ende.content[0].text),
    list_calls: eintragInListe(await antwortVon(welt, "list_calls", { language: "de" }), id),
    check_inbox: await eintragImPosteingang(welt, id),
  };
}

for (const { fall, id, gespeichert, schritt } of [
  { fall: "mit allen früheren Feldern", id: "call_vier_teile_alt", gespeichert: FRUEHER_GESPEICHERT, schritt: { who: null, what: "Zurückrufen.", until: "2027-01-05" } },
  {
    fall: "aus der Zeit der Umstellung, mit neuen und früheren Feldern nebeneinander",
    id: "call_vier_teile_zwischenstand",
    gespeichert: { ...FRUEHER_GESPEICHERT, reached: "person", counterpartyAnswer: ZUGESAGT, nextSteps: [SCHRITT] },
    schritt: SCHRITT,
  },
])
  test(`ein altes Ergebnis ${fall} erscheint in Werkzeugen, /api/state, /api/calls/:id und Datenexport nur mit den vier Teilen`, GRENZE, async (t) => {
    await eingehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell: { reached: "person" } });
    await welt.srv.sql("UPDATE call SET result = $2::jsonb, menu_only = false WHERE id = $1", [id, JSON.stringify(gespeichert)]);

    const result = { reached: "person", counterpartyAnswer: ZUGESAGT, nextSteps: [schritt] };
    for (const [ort, anruf] of Object.entries({
      "/api/state": await ausListe("/api/state", id),
      Datenexport: await ausListe("/api/tenant-data/export", id),
      "/api/calls/:id": await lies(`/api/calls/${id}`),
    })) {
      assert.deepEqual({ summary: anruf.summary, result: anruf.result }, { summary: "Kurz.", result }, ort);
    }

    for (const [ort, ansicht] of Object.entries(await werkzeugAnsichten(id))) {
      const { reached, counterparty_answer: antwort, next_steps: schritte } = ansicht;
      assert.deepEqual({ reached, antwort, schritte }, { reached: "person", antwort: ZUGESAGT, schritte: [schritt] }, ort);
      assert.equal(ansicht.result_summary ?? ansicht.summary, "Kurz.", ort);
      assert.deepEqual(ENTFALLENE_FELDER.filter((feld) => feld in ansicht), [], `${ort} nennt weiter Felder neben den vier Teilen`);
      assert.ok(!JSON.stringify(ansicht).includes(FRUEHERE_ANGABE), `${ort} zeigt eine Angabe aus einem entfallenen Feld`);
    }
  });
