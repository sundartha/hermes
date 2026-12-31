import assert from "node:assert/strict";
import { test } from "node:test";

import { WARTEFRIST_REASON, failureReasonBase, meldetAlsNichtGestartet } from "../../src/begriffe/failure-reason.ts";
import { anrufstartOhneDatenbank } from "../gemeinsam/anrufstart-ohne-datenbank.js";

const EINE_SEKUNDE_OHNE_LEITUNG = ["keine-leitung-frei", "gewartet:1000"];
const GEWAEHLT = ["leitung-belegt", "start-vermerkt", "gewaehlt", "zeitgrenzen-gestellt"];
const abSekunde2 = (gewartetS) => gewartetS >= 2;

const FAELLE = [
  {
    name: "Ist sofort eine Leitung frei, wird genau einmal gewählt, und der Versuch ist vorher vermerkt",
    lage: {},
    ausgang: "gestartet",
    spur: GEWAEHLT,
  },
  {
    name: "Ist dreimal keine Leitung frei, wartet der Anruf je eine Sekunde und wird dann genau einmal gewählt",
    lage: { leitungFrei: [false, false, false, true] },
    ausgang: "gestartet",
    spur: [...EINE_SEKUNDE_OHNE_LEITUNG, ...EINE_SEKUNDE_OHNE_LEITUNG, ...EINE_SEKUNDE_OHNE_LEITUNG, ...GEWAEHLT],
  },
  {
    name: "Wird 120 Sekunden lang keine Leitung frei, endet der Anruf genau dann, ohne gewählt zu werden",
    lage: { leitungFrei: Array(500).fill(false) },
    ausgang: "abgelaufen",
    spur: [...Array(120).fill(EINE_SEKUNDE_OHNE_LEITUNG).flat(), "beendet:wartefrist"],
  },
  {
    name: "Ein Anruf ohne lesbaren Beginn endet sofort, statt endlos zu warten",
    lage: { anruf: { startedAt: undefined } },
    ausgang: "abgelaufen",
    spur: ["beendet:wartefrist"],
  },
  {
    name: "Beginnt die Anrufpause, während der Anruf wartet, endet er ohne Wahl",
    lage: { leitungFrei: [false, false, true], pausiert: abSekunde2 },
    ausgang: "abgesperrt",
    spur: [...EINE_SEKUNDE_OHNE_LEITUNG, ...EINE_SEKUNDE_OHNE_LEITUNG, "beendet:anrufpause"],
  },
  {
    name: "Greift OUTBOUND_FROZEN, während der Anruf wartet, endet er ohne Wahl",
    lage: { leitungFrei: [false, false, true], eingefroren: abSekunde2 },
    ausgang: "abgesperrt",
    spur: [...EINE_SEKUNDE_OHNE_LEITUNG, ...EINE_SEKUNDE_OHNE_LEITUNG, "beendet:outbound-frozen"],
  },
  {
    name: "Bricht der Kunde den Anruf ab, während er wartet, wird er nicht mehr gewählt",
    lage: { leitungFrei: [false, true], anrufNachDemWarten: { status: "cancelled" } },
    ausgang: "abgesperrt",
    spur: EINE_SEKUNDE_OHNE_LEITUNG,
  },
  {
    name: "Wurde der Start schon versucht, wartet und wählt der Anruf nicht noch einmal, Hermes sieht nur beim Anbieter nach",
    lage: { startVersuchtVorS: 0 },
    ausgang: "offen",
    spur: ["beim-anbieter-nachgesehen"],
  },
  {
    name: "Die Anrufpause gilt auch, wenn die 120 Sekunden schon vorbei sind",
    lage: { sekundenSeitAuftrag: 121, pausiert: () => true },
    ausgang: "abgesperrt",
    spur: ["beendet:anrufpause"],
  },
  {
    name: "OUTBOUND_FROZEN gilt auch, wenn die 120 Sekunden schon vorbei sind",
    lage: { sekundenSeitAuftrag: 121, eingefroren: () => true },
    ausgang: "abgesperrt",
    spur: ["beendet:outbound-frozen"],
  },
  {
    name: "Hat der Kunde abgebrochen, bleibt es dabei, auch wenn die 120 Sekunden schon vorbei sind",
    lage: { sekundenSeitAuftrag: 121, anruf: { status: "cancelled" } },
    ausgang: "abgesperrt",
    spur: [],
  },
];

for (const { name, lage, ausgang, spur } of FAELLE)
  test(`Warteschlange: ${name}`, async () => {
    const anrufstart = anrufstartOhneDatenbank(lage);
    assert.equal(await anrufstart.fuehreAus(), ausgang);
    assert.deepEqual(anrufstart.spur, spur);
  });

test("Warteschlange: Verschwindet der Anruf aus dem Speicher, während er wartet, wird er nicht gewählt", async () => {
  const anrufstart = anrufstartOhneDatenbank({ leitungFrei: [false, true], anrufNachDemWarten: null });
  await assert.rejects(anrufstart.fuehreAus(), /ohne bekannten Anruf/);
  assert.deepEqual(anrufstart.spur, EINE_SEKUNDE_OHNE_LEITUNG);
});

test("Warteschlange: Nach 120 Sekunden ohne Leitung meldet Hermes Auslastung, und der Anruf gilt als nicht gestartet", () => {
  assert.equal(WARTEFRIST_REASON, "at-capacity:queue-timeout");
  assert.equal(failureReasonBase(WARTEFRIST_REASON), "at-capacity");
  assert.equal(meldetAlsNichtGestartet(WARTEFRIST_REASON), true);
});
