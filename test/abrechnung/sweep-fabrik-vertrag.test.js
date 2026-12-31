import { test } from "node:test";
import assert from "node:assert/strict";
import { starteSweepTakt } from "../../src/boot.js";

const STUNDE_MS = 3_600_000;

const TEILLAEUFE = [
  { name: "number-month", zweig: "provisioning", methode: "settleDueNumberMonthMeters" },
  { name: "outage-recovery", zweig: "outageWatch", methode: "runRecoverySweep" },
  { name: "outage-selftest", zweig: "outageWatch", methode: "runAlertChannelSelfTest" },
  { name: "outage-hold-escalation", zweig: "outageWatch", methode: "runHoldEscalationSweep" },
  { name: "price-drift", zweig: "priceDriftWatch", methode: "runPriceDriftSweep" },
  { name: "vorspann-aufraeumen", zweig: "vorspannZustand", methode: "raeumeAbgelaufene" },
  { name: "sprachminute-nachbuchen", zweig: "nachbuchlauf", methode: "nachbuchen" },
];

function wachen(aufrufe, fehlerBei) {
  const zweige = {};
  for (const { zweig, methode } of TEILLAEUFE) {
    zweige[zweig] ??= {};
    zweige[zweig][methode] = async (...argumente) => {
      aufrufe.push({ methode, argumente });
      if (methode === fehlerBei) throw new Error(`${methode}-kaputt`);
      return {};
    };
  }
  return zweige;
}

const konfiguration = (intervallMs) => ({ billing: { costTruingSweepIntervalMs: intervallMs } });

function aufzeichnung() {
  const plaene = [];
  return {
    plaene,
    plane: async (name, intervallMs, lauf) => {
      plaene.push({ name, intervallMs, lauf });
    },
  };
}

const anzahl = (aufrufe, methode) => aufrufe.filter((a) => a.methode === methode).length;

test("Sweep-Takt-2: jeder Zeitplan ruft genau seinen Teillauf", async () => {
  const aufrufe = [];
  const zeitplan = aufzeichnung();
  await starteSweepTakt(konfiguration(STUNDE_MS), wachen(aufrufe), zeitplan);
  for (const { name, methode } of TEILLAEUFE) {
    const eintrag = zeitplan.plaene.find((p) => p.name === name);
    await (eintrag.lauf.lauf ?? eintrag.lauf)();
    assert.equal(anzahl(aufrufe, methode), 1, name);
  }
  assert.equal(aufrufe.length, TEILLAEUFE.length);
});

test("Scheitert ein Teillauf, erfährt es der Zeitplan", async () => {
  for (const { name, methode } of TEILLAEUFE) {
    const zeitplan = aufzeichnung();
    await starteSweepTakt(konfiguration(STUNDE_MS), wachen([], methode), zeitplan);
    const { lauf } = zeitplan.plaene.find((p) => p.name === name).lauf;
    await assert.rejects(lauf(), new RegExp(`${methode}-kaputt`), name);
  }
});
