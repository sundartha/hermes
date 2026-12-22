import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { makeLeitungsplaetze } from "../../src/store.js";
import { makeConfigOverrides } from "../helpers.js";

const FREI = "frei";
const VOLL = "anbieter_voll";
const MAX_DAUER_S = 600;
const STANDARD_PLAETZE = 100;
const STANDARD_RESERVE = 10;
const EINSTELLUNGEN = ["telnyxPlaetze", "telnyxPlaetzeReserve"];
const SCHLUESSEL = {
  plaetze: "telnyxPlaetze",
  reserve: "telnyxPlaetzeReserve",
  elevenLabsPlaetze: "elevenLabsPlaetze",
  elevenLabsReserve: "elevenLabsPlaetzeReserve",
};

const anruf = (art, nummer, weg) => ({
  callId: `call_${art}_${nummer}`,
  tenantId: `tenant_${art}_${nummer}`,
  weg,
  maxDauerS: MAX_DAUER_S,
});

function einstellungVorhanden() {
  assert.ok(
    EINSTELLUNGEN.every((schluessel) => Object.hasOwn(config.store, schluessel)),
    "config.store kennt die Einstellungen telnyxPlaetze und telnyxPlaetzeReserve",
  );
}

async function mitEinstellung(einstellung, lauf) {
  einstellungVorhanden();
  const { withConfig } = makeConfigOverrides(config);
  return Object.entries(einstellung).reduceRight(
    (innen, [name, wert]) => () => withConfig(SCHLUESSEL[name], wert, innen),
    lauf,
  )();
}

async function ausgehendeEntscheidungen(plaetze, anzahl, weg) {
  const entscheidungen = [];
  for (let nummer = 1; nummer <= anzahl; nummer += 1) {
    const { entscheidung } = await plaetze.belegenAusgehend(anruf("aus", nummer, weg));
    entscheidungen.push(entscheidung);
  }
  return entscheidungen;
}

const telnyxBelegung = async (plaetze) => (await plaetze.belegung()).find((zeile) => zeile.anbieter === "telnyx");

test("Telnyx-Plaetze aus der Einstellung: ohne Angabe gelten 100 Plaetze und 10 Reserve", () => {
  einstellungVorhanden();
  assert.equal(config.store.telnyxPlaetze, STANDARD_PLAETZE);
  assert.equal(config.store.telnyxPlaetzeReserve, STANDARD_RESERVE);
});

test("Telnyx-Plaetze aus der Einstellung: ohne Angabe bekommen von 91 ausgehenden Telnyx-Anrufen 90 einen Platz, Kapazitaet 100", async () => {
  einstellungVorhanden();
  const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
  const entscheidungen = await ausgehendeEntscheidungen(plaetze, 91, "telnyx");
  assert.deepEqual(entscheidungen, [...Array(90).fill(FREI), VOLL]);
  assert.equal((await telnyxBelegung(plaetze)).kapazitaet, STANDARD_PLAETZE);
});

const TABELLE = [
  {
    name: "TELNYX_PLAETZE=3 und Reserve 1, Weg telnyx: 2 ausgehende bekommen einen Platz, der 3. nicht, Kapazitaet 3",
    einstellung: { plaetze: 3, reserve: 1 },
    weg: "telnyx",
    erwartet: [FREI, FREI, VOLL],
    kapazitaet: 3,
  },
  {
    name: "TELNYX_PLAETZE=3 und Reserve 0, Weg elevenlabs mit 10 ElevenLabs-Plaetzen: 3 bekommen einen Platz, der 4. nicht",
    einstellung: { plaetze: 3, reserve: 0, elevenLabsPlaetze: 10, elevenLabsReserve: 0 },
    weg: "elevenlabs",
    erwartet: [FREI, FREI, FREI, VOLL],
    kapazitaet: 3,
  },
  {
    name: "nur TELNYX_PLAETZE=10, die Reserve bleibt 10: kein ausgehender bekommt einen Platz",
    einstellung: { plaetze: 10 },
    weg: "telnyx",
    erwartet: [VOLL],
    kapazitaet: 10,
  },
];

for (const { name, einstellung, weg, erwartet, kapazitaet } of TABELLE) {
  test(`Telnyx-Plaetze aus der Einstellung: ${name}`, async () => {
    await mitEinstellung(einstellung, async () => {
      const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
      assert.deepEqual(await ausgehendeEntscheidungen(plaetze, erwartet.length, weg), erwartet, `Entscheidungen fuer ${name}`);
      assert.equal((await telnyxBelegung(plaetze)).kapazitaet, kapazitaet, `telnyx meldet Kapazitaet ${kapazitaet}`);
    });
  });
}

const RESERVE_TABELLE = [
  {
    name: "TELNYX_PLAETZE=3 und Reserve 1: nach 2 ausgehenden bleibt der 3. Platz dem eingehenden, belegt 3 von 3",
    einstellung: { plaetze: 3, reserve: 1 },
    erwartet: [FREI, FREI, VOLL],
    belegung: { anbieter: "telnyx", belegt: 3, kapazitaet: 3 },
  },
  {
    name: "Gegenprobe TELNYX_PLAETZE=3 und Reserve 0: 3 ausgehende belegen alles, der eingehende wird trotzdem gezaehlt, belegt 4 von 3",
    einstellung: { plaetze: 3, reserve: 0 },
    erwartet: [FREI, FREI, FREI],
    belegung: { anbieter: "telnyx", belegt: 4, kapazitaet: 3 },
  },
];

for (const { name, einstellung, erwartet, belegung } of RESERVE_TABELLE) {
  test(`Telnyx-Reserve fuer eingehende: ${name}`, async () => {
    await mitEinstellung(einstellung, async () => {
      const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
      assert.deepEqual(await ausgehendeEntscheidungen(plaetze, erwartet.length, "telnyx"), erwartet, `Entscheidungen fuer ${name}`);
      await plaetze.belegenEingehend(anruf("ein", 1, "telnyx"));
      assert.deepEqual(await telnyxBelegung(plaetze), belegung);
    });
  });
}

async function eingehendeBelegen(plaetze, anzahl) {
  for (let nummer = 1; nummer <= anzahl; nummer += 1) await plaetze.belegenEingehend(anruf("ein", nummer, "telnyx"));
}

const EINGEHEND_ZUERST_TABELLE = [
  {
    name: "TELNYX_PLAETZE=3 und Reserve 1: sind 3 eingehende belegt, bekommt kein ausgehender einen Platz",
    einstellung: { plaetze: 3, reserve: 1 },
    eingehend: 3,
    belegung: { anbieter: "telnyx", belegt: 3, kapazitaet: 3 },
  },
  {
    name: "TELNYX_PLAETZE=2 und Reserve 2: kein ausgehender bekommt einen Platz, der eingehende wird gezaehlt und nicht abgewiesen",
    einstellung: { plaetze: 2, reserve: 2 },
    eingehend: 1,
    belegung: { anbieter: "telnyx", belegt: 1, kapazitaet: 2 },
  },
];

for (const { name, einstellung, eingehend, belegung } of EINGEHEND_ZUERST_TABELLE) {
  test(`Telnyx-Reserve fuer eingehende: ${name}`, async () => {
    await mitEinstellung(einstellung, async () => {
      const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
      await eingehendeBelegen(plaetze, eingehend);
      assert.deepEqual(await telnyxBelegung(plaetze), belegung, `eingehende gezaehlt fuer ${name}`);
      assert.deepEqual(await ausgehendeEntscheidungen(plaetze, 1, "telnyx"), [VOLL], `ausgehend fuer ${name}`);
      assert.deepEqual(await telnyxBelegung(plaetze), belegung, `der abgewiesene ausgehende belegt nichts fuer ${name}`);
    });
  });
}
