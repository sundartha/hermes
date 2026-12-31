import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { makeLeitungsplaetze } from "../../src/store/eingang.js";
import { makeConfigOverrides } from "../helpers.js";

const FREI = "frei";
const VOLL = "anbieter_voll";
const STANDARD_PLAETZE = 6;
const STANDARD_RESERVE = 2;
const TELNYX_KAPAZITAET = 100;

const anruf = (art, nummer) => ({
  callId: `call_${art}_${nummer}`,
  tenantId: `tenant_${art}_${nummer}`,
  weg: "elevenlabs",
});

function einstellungVorhanden() {
  assert.ok(
    Object.hasOwn(config.store, "elevenLabsPlaetze") && Object.hasOwn(config.store, "elevenLabsPlaetzeReserve"),
    "config.store kennt die Einstellungen elevenLabsPlaetze und elevenLabsPlaetzeReserve",
  );
}

async function mitEinstellung({ plaetze, reserve }, lauf) {
  einstellungVorhanden();
  const { withConfig } = makeConfigOverrides(config);
  const mitReserve = () => (reserve === undefined ? lauf() : withConfig("elevenLabsPlaetzeReserve", reserve, lauf));
  return plaetze === undefined ? mitReserve() : withConfig("elevenLabsPlaetze", plaetze, mitReserve);
}

async function ausgehendeEntscheidungen(plaetze, anzahl) {
  const entscheidungen = [];
  for (let nummer = 1; nummer <= anzahl; nummer += 1) {
    const { entscheidung } = await plaetze.belegenAusgehend(anruf("aus", nummer));
    entscheidungen.push(entscheidung);
  }
  return entscheidungen;
}

const elevenLabsBelegung = async (plaetze) => (await plaetze.belegung()).find((zeile) => zeile.anbieter === "elevenlabs");
const telnyxBelegung = async (plaetze) => (await plaetze.belegung()).find((zeile) => zeile.anbieter === "telnyx");

const TABELLE = [
  {
    name: "ohne beide Einstellungen: von 6 ausgehenden bekommen 4 einen Platz, Kapazitaet 6",
    einstellung: {},
    anfragen: 6,
    erwartet: [FREI, FREI, FREI, FREI, VOLL, VOLL],
    kapazitaet: STANDARD_PLAETZE,
  },
  {
    name: "ELEVENLABS_PLAETZE=10 ohne Reserve: 8 ausgehende bekommen einen Platz, der 9. nicht, Kapazitaet 10",
    einstellung: { plaetze: 10 },
    anfragen: 9,
    erwartet: [FREI, FREI, FREI, FREI, FREI, FREI, FREI, FREI, VOLL],
    kapazitaet: 10,
  },
  {
    name: "ELEVENLABS_PLAETZE=3 und Reserve 1: 2 ausgehende bekommen einen Platz, der 3. nicht, Kapazitaet 3",
    einstellung: { plaetze: 3, reserve: 1 },
    anfragen: 3,
    erwartet: [FREI, FREI, VOLL],
    kapazitaet: 3,
  },
  {
    name: "ELEVENLABS_PLAETZE=2 und Reserve 2: kein ausgehender bekommt einen Platz, Kapazitaet 2",
    einstellung: { plaetze: 2, reserve: 2 },
    anfragen: 1,
    erwartet: [VOLL],
    kapazitaet: 2,
  },
  {
    name: "ELEVENLABS_PLAETZE=1 und Reserve 0 genau am Minimum: 1 ausgehender bekommt einen Platz, der 2. nicht, Kapazitaet 1",
    einstellung: { plaetze: 1, reserve: 0 },
    anfragen: 2,
    erwartet: [FREI, VOLL],
    kapazitaet: 1,
  },
];

for (const { name, einstellung, anfragen, erwartet, kapazitaet } of TABELLE) {
  test(`ElevenLabs-Plaetze aus der Einstellung: ${name}`, async () => {
    await mitEinstellung(einstellung, async () => {
      const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
      assert.deepEqual(await ausgehendeEntscheidungen(plaetze, anfragen), erwartet, `Entscheidungen fuer ${name}`);
      assert.equal((await elevenLabsBelegung(plaetze)).kapazitaet, kapazitaet, `elevenlabs meldet Kapazitaet ${kapazitaet}`);
      assert.equal((await telnyxBelegung(plaetze)).kapazitaet, TELNYX_KAPAZITAET, "telnyx bleibt bei 100");
    });
  });
}

test("ElevenLabs-Plaetze aus der Einstellung: ohne Angabe gelten 6 Plaetze und 2 Reserve", () => {
  einstellungVorhanden();
  assert.equal(config.store.elevenLabsPlaetze, STANDARD_PLAETZE);
  assert.equal(config.store.elevenLabsPlaetzeReserve, STANDARD_RESERVE);
});

test("ElevenLabs-Plaetze aus der Einstellung: ELEVENLABS_PLAETZE=3, Reserve 1 und 3 eingehende belegt, dann bekommt kein ausgehender einen Platz", async () => {
  await mitEinstellung({ plaetze: 3, reserve: 1 }, async () => {
    const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
    for (let nummer = 1; nummer <= 3; nummer += 1) await plaetze.belegenEingehend(anruf("ein", nummer));
    assert.deepEqual(await ausgehendeEntscheidungen(plaetze, 1), [VOLL], "kein ausgehender Platz, wenn 3 eingehende belegen");
    assert.deepEqual(await elevenLabsBelegung(plaetze), { anbieter: "elevenlabs", belegt: 3, kapazitaet: 3 });
  });
});

test("ElevenLabs-Plaetze aus der Einstellung: ELEVENLABS_PLAETZE=2 und Reserve 2, ein eingehender wird trotzdem gezaehlt und nicht abgewiesen", async () => {
  await mitEinstellung({ plaetze: 2, reserve: 2 }, async () => {
    const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
    await plaetze.belegenEingehend(anruf("ein", 1));
    assert.deepEqual(await ausgehendeEntscheidungen(plaetze, 1), [VOLL], "kein ausgehender Platz bei Reserve gleich Plaetzen");
    assert.deepEqual(await elevenLabsBelegung(plaetze), { anbieter: "elevenlabs", belegt: 1, kapazitaet: 2 });
  });
});

test("Eingehende Anrufe, die nur Telnyx fuehrt, nehmen ausgehenden Anrufen keinen ElevenLabs-Platz weg", async () => {
  await mitEinstellung({ plaetze: 1, reserve: 0 }, async () => {
    const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
    await plaetze.belegenEingehend({ ...anruf("ein", 1), weg: "telnyx" });
    assert.deepEqual(await ausgehendeEntscheidungen(plaetze, 1), [FREI]);
  });
});
