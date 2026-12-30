import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { isoVor } from "../_iel-inbound-harness.js";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const MAX_S = 60;
const SEKUNDEN_JE_MINUTE = 60;
const FRISTEN_TAKT_MS = "40";
const GRENZE = { timeout: 120_000 };

const FAELLE = [
  { id: "eine-minute", minuten: 1, status: "completed" },
  { id: "neun-minuten", minuten: 9, status: "completed" },
  { id: "elf-minuten", minuten: 11, status: "failed" },
];

function abgelaufenVorMinuten({ id, minuten }) {
  const answeredAt = isoVor(MAX_S + minuten * SEKUNDEN_JE_MINUTE);
  return seedCall({ id, answeredAt, startedAt: answeredAt, maxDurationS: MAX_S });
}

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { FRISTEN_TAKT_MS },
    seed: seedState({ calls: FAELLE.map(abgelaufenVorMinuten) }),
  });
}, GRENZE);

after(() => srv?.stop(), GRENZE);

for (const { id, minuten, status } of FAELLE) {
  test(`Nach einem Neustart endet ein Anruf, dessen Hoechstdauer seit ${minuten} min vorbei ist, als ${status}`, GRENZE, async (t) => {
    const beendet = await srv.warteBis(t, async () => {
      const anruf = (await srv.leseSpeicher()).calls.find((c) => c.id === id);
      return anruf.billedAt && anruf;
    });
    assert.equal(beendet.status, status);
  });
}
