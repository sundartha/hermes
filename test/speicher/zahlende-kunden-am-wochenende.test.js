import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { leitzahl, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const WOCHE = "2027-01-04";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";

const DEZEMBER = "2026-12-20T10:00:00.000Z";
const VOR_DER_WOCHE = "2027-01-02T10:00:00.000Z";
const DIENSTAG = "2027-01-05T10:00:00.000Z";
const FREITAG = "2027-01-08T10:00:00.000Z";
const SAMSTAG = "2027-01-09T10:00:00.000Z";
const MONTAG_DANACH = "2027-01-11T10:00:00.000Z";
const DIENSTAG_DANACH = "2027-01-12T10:00:00.000Z";

const hermes = await starteHermesMitExport(after);

beforeEach(() => hermes.leere());

const vertrag = (am, abo = "sub_a") => ({ anlass: "vertrag", abo, am });
const ende = (am, abo = "sub_a") => ({ anlass: "abo_ende", abo, am });
const problem = (am, anlass = "zahlungsproblem") => ({ anlass, abo: "sub_a", am });

const ZAHLT = [
  { kunde: "ein Kunde, dessen Vertrag in der Woche begann,", heute: "aktiv", mails: [vertrag(DIENSTAG)] },
  { kunde: "ein Kunde, dessen Abo erst am Dienstag danach endete,", heute: "beendet", mails: [vertrag(VOR_DER_WOCHE), ende(DIENSTAG_DANACH)] },
  { kunde: "ein Bestandskunde, zu dessen laufendem Abo es keinen Vertrag gibt,", heute: "aktiv", mails: [] },
  { kunde: "ein Bestandskunde ohne Vertrag, dessen Abo am Dienstag danach endete,", heute: "beendet", mails: [ende(DIENSTAG_DANACH)] },
  { kunde: "ein Kunde, der nach dem Ende seines alten Abos ein neues hat,", heute: "aktiv", abo: "sub_b", mails: [vertrag(DEZEMBER), ende(DIENSTAG), vertrag(FREITAG, "sub_b")] },
  { kunde: "ein Kunde, dessen Zahlung erst seit Montag danach offen ist,", heute: "zahlung_offen", mails: [vertrag(DEZEMBER), problem(MONTAG_DANACH)] },
  {
    kunde: "ein Kunde, dessen Zahlung zum zweiten Mal offen ist, diesmal seit Montag danach,",
    heute: "zahlung_offen",
    mails: [vertrag(DEZEMBER), problem(VOR_DER_WOCHE), problem(MONTAG_DANACH, "zahlungsproblem:1")],
  },
  { kunde: "ein Kunde mit längst gelöstem Zahlungsproblem, dessen Abo am Dienstag danach endete,", heute: "beendet", mails: [vertrag(DEZEMBER), problem(VOR_DER_WOCHE), ende(DIENSTAG_DANACH)] },
];

const ZAHLT_NICHT = [
  { kunde: "ein Kunde, dessen Vertrag erst am Montag danach begann,", heute: "aktiv", mails: [vertrag(MONTAG_DANACH)] },
  { kunde: "ein Kunde, dessen Vertrag nie freigegeben wurde,", heute: "aktiv", mails: [{ ...vertrag(DIENSTAG), freigegeben: null }] },
  { kunde: "ein Kunde, dessen Abo am Samstag der Woche endete,", heute: "beendet", mails: [vertrag(VOR_DER_WOCHE), ende(SAMSTAG)] },
  { kunde: "ein früherer Kunde, dessen Abo beendet ist und zu dem es weder Vertrag noch Ende gibt,", heute: "beendet", mails: [] },
  { kunde: "ein Kunde, dessen neues Abo am Samstag endete und dessen altes nie ein Ende bekam,", heute: "beendet", abo: "sub_b", mails: [vertrag(DEZEMBER), vertrag(VOR_DER_WOCHE, "sub_b"), ende(SAMSTAG, "sub_b")] },
  { kunde: "ein Kunde, dessen Zahlung seit Freitag offen ist,", heute: "zahlung_offen", mails: [vertrag(DEZEMBER), problem(FREITAG)] },
  {
    kunde: "ein Kunde, dessen Zahlung zum zweiten Mal offen ist, diesmal seit Freitag,",
    heute: "zahlung_offen",
    mails: [vertrag(DEZEMBER), problem(VOR_DER_WOCHE), problem(FREITAG, "zahlungsproblem:1")],
  },
  { kunde: "ein Kunde mit offener Zahlung, deren Beginn nirgends steht,", heute: "zahlung_offen", mails: [vertrag(DEZEMBER)] },
];

async function zahlendeNebenEinemSicheren(t, { heute, abo = "sub_a", mails }) {
  await hermes.legeZahlendenKundenAn("kunde-sicher");
  await hermes.legeKundenAn("kunde-geprueft", { abo, aboZustand: heute });
  for (const mail of mails) await hermes.kundenmail({ kunde: "kunde-geprueft", ...mail });
  await hermes.laufAm(MITTWOCH_DANACH);
  return leitzahl(await hermes.naechsterExport(t), WOCHE).zahlende;
}

for (const fall of ZAHLT) {
  test(`Am Ende der Woche vom 4. bis 10. Januar zählt ${fall.kunde} als zahlend`, ZEITGRENZE, async (t) => {
    assert.deepEqual(await zahlendeNebenEinemSicheren(t, fall), [2], "zahlende Kunden zusammen mit einem sicher zahlenden");
  });
}

for (const fall of ZAHLT_NICHT) {
  test(`Am Ende der Woche vom 4. bis 10. Januar zählt ${fall.kunde} nicht als zahlend`, ZEITGRENZE, async (t) => {
    assert.deepEqual(await zahlendeNebenEinemSicheren(t, fall), [1], "zahlende Kunden zusammen mit einem sicher zahlenden");
  });
}
