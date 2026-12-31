import { test } from "node:test";
import assert from "node:assert/strict";
import { lastDayOfMonth, monthsForward, oneMonthBack, yearMonthKey } from "../../src/utils/month.ts";

const iso = (wert) => wert.toISOString();

const EINEN_MONAT_ZURUECK = [
  ["2027-03-31T00:00:00.000Z", "2027-02-28T00:00:00.000Z"],
  ["2028-03-31T00:00:00.000Z", "2028-02-29T00:00:00.000Z"],
  ["2027-05-31T00:00:00.000Z", "2027-04-30T00:00:00.000Z"],
  ["2027-03-30T00:00:00.000Z", "2027-02-28T00:00:00.000Z"],
  ["2028-02-29T00:00:00.000Z", "2028-01-29T00:00:00.000Z"],
  ["2029-01-15T00:00:00.000Z", "2028-12-15T00:00:00.000Z"],
  ["2027-07-15T14:23:17.000Z", "2027-06-15T14:23:17.000Z"],
  ["2027-03-31T23:30:45.000Z", "2027-02-28T23:30:45.000Z"],
  ["2028-03-31T09:05:59.000Z", "2028-02-29T09:05:59.000Z"],
  ["2027-03-28T14:23:17.000Z", "2027-02-28T14:23:17.000Z"],
  ["2029-01-31T14:23:17.000Z", "2028-12-31T14:23:17.000Z"],
];

const MONATSLETZTER = [
  ["2027-02-10T12:00:00Z", "2027-02-28T00:00:00.000Z"],
  ["2028-02-10T12:00:00Z", "2028-02-29T00:00:00.000Z"],
  ["2027-04-05T14:23:17Z", "2027-04-30T00:00:00.000Z"],
  ["2027-06-30T23:59:59Z", "2027-06-30T00:00:00.000Z"],
  ["2027-09-01T00:00:00Z", "2027-09-30T00:00:00.000Z"],
  ["2027-11-15T10:00:00Z", "2027-11-30T00:00:00.000Z"],
  ["2027-01-31T10:00:00Z", "2027-01-31T00:00:00.000Z"],
  ["2027-03-01T10:00:00Z", "2027-03-31T00:00:00.000Z"],
  ["2027-05-20T10:00:00Z", "2027-05-31T00:00:00.000Z"],
  ["2027-07-20T10:00:00Z", "2027-07-31T00:00:00.000Z"],
  ["2027-08-20T10:00:00Z", "2027-08-31T00:00:00.000Z"],
  ["2027-10-20T10:00:00Z", "2027-10-31T00:00:00.000Z"],
  ["2027-12-20T10:00:00Z", "2027-12-31T00:00:00.000Z"],
];

const ZEITZONEN = ["UTC", "Pacific/Kiritimati", "Pacific/Pago_Pago"];
const SCHLUESSEL = [
  ["2029-01-01T00:30:00Z", "2029-01"],
  ["2028-12-31T23:30:00Z", "2028-12"],
  ["2027-09-15T12:00:00Z", "2027-09"],
];

const mitZeitzone = (zone, aktion) => {
  const urspruenglich = process.env.TZ;
  process.env.TZ = zone;
  try {
    aktion();
  } finally {
    if (urspruenglich === undefined) delete process.env.TZ;
    else process.env.TZ = urspruenglich;
  }
};

const ohneEingabeZuAendern = (funktion, eingabe) => {
  const at = new Date(eingabe);
  const ergebnis = funktion(at);
  assert.deepEqual(at, new Date(eingabe), `${eingabe}: Eingabe bleibt unverändert`);
  return ergebnis;
};

const pruefeTabelle = (funktion, tabelle) => {
  for (const [eingabe, erwartet] of tabelle) {
    assert.equal(iso(ohneEingabeZuAendern(funktion, eingabe)), erwartet, eingabe);
  }
};

test("oneMonthBack: Tabelle mit Kappung am Monatsende, Uhrzeit bleibt, Januar springt in den Dezember", () => {
  pruefeTabelle(oneMonthBack, EINEN_MONAT_ZURUECK);
});

test("lastDayOfMonth: Date auf 00:00 UTC des letzten Tages, Februar je nach Schaltjahr", () => {
  for (const [eingabe, erwartet] of MONATSLETZTER) {
    const ergebnis = ohneEingabeZuAendern(lastDayOfMonth, eingabe);
    assert.ok(ergebnis instanceof Date, eingabe);
    assert.equal(iso(ergebnis), erwartet, eingabe);
  }
});

test("yearMonthKey: zweistellige Monate in UTC, auch bei verschobener lokaler Zeitzone", () => {
  for (const zone of ZEITZONEN) {
    mitZeitzone(zone, () => {
      for (const [eingabe, erwartet] of SCHLUESSEL) {
        assert.equal(ohneEingabeZuAendern(yearMonthKey, eingabe), erwartet, `${zone} ${eingabe}`);
      }
    });
  }
});

const MONATE_VOR = [
  ["2025-12-24T10:00:00.000Z", 12, "2026-12-24T10:00:00.000Z"],
  ["2024-02-29T00:00:00.000Z", 12, "2025-02-28T00:00:00.000Z"],
  ["2024-02-29T00:00:00.000Z", 48, "2028-02-29T00:00:00.000Z"],
  ["2027-01-31T23:30:45.000Z", 1, "2027-02-28T23:30:45.000Z"],
  ["2027-08-31T09:05:59.000Z", 1, "2027-09-30T09:05:59.000Z"],
  ["2027-11-15T14:23:17.000Z", 3, "2028-02-15T14:23:17.000Z"],
];

for (const [eingabe, monate, erwartet] of MONATE_VOR) {
  test(`monthsForward: ${eingabe} + ${monate} Monate → ${erwartet} (Monatsende gekappt, Uhrzeit bleibt, UTC)`, () => {
    for (const zone of ZEITZONEN) {
      mitZeitzone(zone, () => {
        const at = new Date(eingabe);
        assert.equal(iso(monthsForward(at, monate)), erwartet, zone);
        assert.equal(iso(at), eingabe, `${zone}: Eingabe bleibt unverändert`);
      });
    }
  });
}
