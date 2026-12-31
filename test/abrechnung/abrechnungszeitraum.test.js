import { test } from "node:test";
import assert from "node:assert/strict";
import { periodStartFromEnd, resolvePeriodStartIso } from "../../src/begriffe/period.ts";

const MS_JE_SEKUNDE = 1000;

const unterZeitzone = (zone, pruefung) => {
  const vorher = process.env.TZ;
  process.env.TZ = zone;
  try {
    pruefung();
  } finally {
    if (vorher === undefined) delete process.env.TZ;
    else process.env.TZ = vorher;
  }
};

const sekundenAus = (iso) => Date.parse(iso) / MS_JE_SEKUNDE;
const isoBeginnAusEnde = (endeIso) => periodStartFromEnd(sekundenAus(endeIso)).toISOString();

const ENDE_ZU_BEGINN_MIT_UHRZEIT = [
  ["2027-07-15T08:45:00.000Z", "2027-06-15T08:45:00.000Z"],
  ["2027-07-15T08:45:17.000Z", "2027-06-15T08:45:17.000Z"],
  ["2027-03-29T22:10:00.000Z", "2027-02-28T22:10:00.000Z"],
  ["2027-03-30T01:00:00.000Z", "2027-02-28T01:00:00.000Z"],
  ["2027-03-31T23:59:00.000Z", "2027-02-28T23:59:00.000Z"],
  ["2028-03-30T00:30:00.000Z", "2028-02-29T00:30:00.000Z"],
  ["2027-05-31T12:00:00.000Z", "2027-04-30T12:00:00.000Z"],
  ["2027-01-31T23:00:00.000Z", "2026-12-31T23:00:00.000Z"],
  ["2027-10-31T00:15:00.000Z", "2027-09-30T00:15:00.000Z"],
  ["2027-12-31T00:00:00.000Z", "2027-11-30T00:00:00.000Z"],
];

const ZEITZONEN = ["UTC", "Europe/Berlin", "Pacific/Kiritimati", "America/Los_Angeles"];

test("[NIE1] Beginn ist derselbe Tag im Vormonat, hoechstens dessen Letzter, mit gleicher UTC-Uhrzeit in jeder Zeitzone", () => {
  for (const zone of ZEITZONEN) {
    unterZeitzone(zone, () => {
      for (const [ende, beginn] of ENDE_ZU_BEGINN_MIT_UHRZEIT) {
        assert.equal(isoBeginnAusEnde(ende), beginn, `Ende ${ende} unter TZ=${zone}`);
      }
    });
  }
});

test("[NIE2] gespeicherter Periodenbeginn hat Vorrang vor dem aus dem Ende abgeleiteten", () => {
  const ende = sekundenAus("2027-03-31T00:00:00.000Z");
  assert.equal(
    resolvePeriodStartIso({
      currentPeriodStart: sekundenAus("2027-03-10T06:00:00.000Z"),
      currentPeriodEnd: ende,
    }),
    "2027-03-10T06:00:00.000Z",
  );
  assert.equal(
    resolvePeriodStartIso({ currentPeriodStart: null, currentPeriodEnd: ende }),
    "2027-02-28T00:00:00.000Z",
  );
});

test("Kennt die Datenbank weder Beginn noch Ende des Abos, gibt es keinen Periodenbeginn", () => {
  assert.equal(resolvePeriodStartIso({ currentPeriodStart: null, currentPeriodEnd: null }), null);
});
