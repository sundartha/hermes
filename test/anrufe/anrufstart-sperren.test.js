import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufstartOhneDatenbank } from "../gemeinsam/anrufstart-ohne-datenbank.js";

const ZEHN_MINUTEN_S = 600;

const nichtLesbar = () => {
  throw new Error("Sperre nicht lesbar");
};

const FAELLE = [
  {
    name: "Greift OUTBOUND_FROZEN nach der Annahme des Auftrags, endet der Anruf mit diesem Grund und wird nicht gewählt",
    lage: { eingefroren: () => true },
    ausgang: "abgesperrt",
    spur: ["beendet:outbound-frozen"],
  },
  {
    name: "Beginnt die Anrufpause nach der Annahme des Auftrags, endet der Anruf mit diesem Grund und wird nicht gewählt",
    lage: { pausiert: () => true },
    ausgang: "abgesperrt",
    spur: ["beendet:anrufpause"],
  },
  {
    name: "Einen abgebrochenen Anruf wählt Hermes nicht und beendet ihn kein zweites Mal",
    lage: { anruf: { status: "cancelled" } },
    ausgang: "abgesperrt",
    spur: [],
  },
  {
    name: "Greift eine Sperre erst nach dem Startversuch, sieht Hermes beim Anbieter nach und beendet den Anruf ohne neue Wahl als unklar",
    lage: { eingefroren: () => true, startVersuchtVorS: ZEHN_MINUTEN_S },
    ausgang: "unklar",
    spur: ["beim-anbieter-nachgesehen", "beendet:start-unklar"],
  },
  {
    name: "Findet Hermes das Gespräch nach einem Startversuch beim Anbieter, gelten auch dafür die Zeitgrenzen",
    lage: { startVersuchtVorS: ZEHN_MINUTEN_S, gespraecheBeimAnbieter: ["conv_neu"] },
    ausgang: "abgeglichen",
    spur: ["beim-anbieter-nachgesehen", "gespraech-gefunden:conv_neu", "zeitgrenzen-gestellt"],
  },
];

for (const { name, lage, ausgang, spur } of FAELLE)
  test(`Anrufstart: ${name}`, async () => {
    const anrufstart = anrufstartOhneDatenbank(lage);
    assert.equal(await anrufstart.fuehreAus(), ausgang);
    assert.deepEqual(anrufstart.spur, spur);
  });

for (const { name, lage } of [
  { name: "OUTBOUND_FROZEN", lage: { eingefroren: nichtLesbar } },
  { name: "die Anrufpause", lage: { pausiert: nichtLesbar } },
])
  test(`Anrufstart: Kann Hermes ${name} nicht lesen, wählt es nicht`, async () => {
    const anrufstart = anrufstartOhneDatenbank(lage);
    await assert.rejects(anrufstart.fuehreAus(), /Sperre nicht lesbar/);
    assert.deepEqual(anrufstart.spur, []);
  });

test("Anrufstart: Scheitert die Wahl, wird sie beim nächsten Versuch nicht wiederholt", async () => {
  const anrufstart = anrufstartOhneDatenbank({ startFehler: new Error("Zeitablauf") });
  await assert.rejects(anrufstart.fuehreAus(), /Zeitablauf/);
  assert.equal(await anrufstart.fuehreAus(), "offen");
  assert.deepEqual(anrufstart.spur, ["leitung-belegt", "start-vermerkt", "gewaehlt", "beim-anbieter-nachgesehen"]);
});
