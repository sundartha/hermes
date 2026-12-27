import assert from "node:assert/strict";
import { test } from "node:test";

import { runOutageRecoverySweep } from "../../src/anrufe/eingang.ts";
import { speicherBereiche } from "../../src/store/eingang.js";
import { anrufLesungenBeobachten, ausfallSpeicher } from "../gemeinsam/ausfall-speicher.js";
import { BOOTSTRAP_TENANT_ID, legeAnrufeAn, makePgTestStore } from "../pg-helpers.js";

const MINUTE_MS = 60_000;
const FENSTER_MS = 60 * MINUTE_MS;
const JETZT_MS = Date.parse("2026-09-11T12:00:00.000Z");
const VORHIN = new Date(JETZT_MS - MINUTE_MS).toISOString();
const BUCKET = "not-placed:invite-403";
const CONFIG = { billing: { outageAlertWindowMs: FENSTER_MS, betterstackAlertUrl: "" } };

const anruf = (felder) => ({ id: "call_andere_instanz", tenantId: BOOTSTRAP_TENANT_ID, direction: "outbound", endedAt: VORHIN, ...felder });

async function mitAnrufEinerAnderenInstanz({ call, outageAlerts }) {
  const beobachtet = anrufLesungenBeobachten((await makePgTestStore()).db);
  const speicher = await ausfallSpeicher({ db: beobachtet.db, outageAlerts });
  await legeAnrufeAn(speicher.db, [call]);
  return { ...speicher, stoeren: beobachtet.stoeren };
}

test("AUSFALL-SQL-ERHOLUNG: der erfolgreiche Anruf einer anderen Instanz beendet den Ausfall, bei Lesefehler wirft der Lauf und der Ausfall bleibt offen", async () => {
  const aufbau = { call: anruf({ answeredAt: VORHIN }), outageAlerts: [{ code: BUCKET, firstSeenAt: VORHIN }] };
  const lauf = ({ store }) => runOutageRecoverySweep({ store, config: CONFIG, audit: () => {}, nowMs: JETZT_MS });

  const gestoert = await mitAnrufEinerAnderenInstanz(aufbau);
  gestoert.stoeren();
  await assert.rejects(lauf(gestoert), /anrufe-lesen-ausgefallen/);
  assert.equal((await gestoert.marken())[0].closedAt, null);

  const lesbar = await mitAnrufEinerAnderenInstanz(aufbau);
  await lauf(lesbar);
  assert.ok((await lesbar.marken())[0].closedAt, "der Ausfall ist beendet");
});

test("AUSFALL-SQL-URTEIL: das Urteil sieht Anrufe einer anderen Instanz, bei Lesefehler wirft es und setzt keinen Marker", async () => {
  const aufbau = { call: anruf({ failureReason: `${BUCKET}-D51` }), outageAlerts: [] };
  const urteilen = async ({ store }, gesehen) =>
    speicherBereiche(store).ausfall.urteilClaimen({
      bucket: BUCKET,
      nowMs: JETZT_MS,
      windowMs: FENSTER_MS,
      beurteile: ({ calls }) => {
        gesehen.push(...calls.map((call) => call.failureReason));
        return "alarm";
      },
      istAlarm: (ergebnis) => ergebnis === "alarm",
    });

  const gestoert = await mitAnrufEinerAnderenInstanz(aufbau);
  gestoert.stoeren();
  const ungesehen = [];
  await assert.rejects(urteilen(gestoert, ungesehen), /anrufe-lesen-ausgefallen/);
  assert.deepEqual(ungesehen, []);
  assert.deepEqual(await gestoert.marken(), []);

  const lesbar = await mitAnrufEinerAnderenInstanz(aufbau);
  const gesehen = [];
  assert.equal(await urteilen(lesbar, gesehen), "alarm");
  assert.deepEqual(gesehen, [`${BUCKET}-D51`]);
  assert.deepEqual((await lesbar.marken()).map(({ code }) => code), [BUCKET]);
});
