import assert from "node:assert/strict";
import { test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { starteHermesAufTestdatenbankMitAusfallVorab } from "./hilfe-7235-ausfall-vorab.js";

const ZEITGRENZE_MS = 120_000;
const GRUND = "not-placed:invite-403";
const VORFALL_SQL = `SELECT closed_at IS NOT NULL AS geschlossen FROM outage_alert WHERE code = '${GRUND}'`;

async function starteMitBeendetemAusfall(t) {
  const eingang = await starteBetterStackAttrappe();
  t.after(() => eingang.close());
  const vorhin = isoVor(60);
  const srv = await starteHermesAufTestdatenbankMitAusfallVorab({
    env: { OUTAGE_ALERT_WINDOW_MS: "3600000", BETTERSTACK_ALERT_URL: eingang.url },
    seed: {
      ...seedState({ calls: [seedCall({ id: "call_gelungen", status: "completed", startedAt: vorhin, answeredAt: vorhin, endedAt: vorhin })] }),
      outageAlerts: [{ code: GRUND, firstSeenAt: vorhin, lastSeenAt: vorhin, lastAttemptAt: vorhin, reportedAt: vorhin, deliveredChannels: "better-stack" }],
    },
  });
  t.after(() => srv.stop());
  await srv.hintergrund.anhalten();
  return { srv, eingang };
}

test("Kann ein geplanter Lauf die Datenbank nicht lesen, erfährt der Aufrufer ihre Meldung, und der nächste Lauf nach der Behebung schließt den Vorfall", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, eingang } = await starteMitBeendetemAusfall(t);
  await srv.sql("ALTER TABLE outage_alert RENAME TO outage_alert_weg");
  await assert.rejects(srv.hintergrund.starte("outage-recovery"), { message: 'relation "outage_alert" does not exist' });
  assert.deepEqual(eingang.meldungen, [], "ohne lesbaren Vorfall geht keine Meldung hinaus");

  await srv.sql("ALTER TABLE outage_alert_weg RENAME TO outage_alert");
  await srv.hintergrund.starte("outage-recovery");
  assert.deepEqual((await srv.sql(VORFALL_SQL)).rows, [{ geschlossen: true }]);
  assert.deepEqual(eingang.meldungen.map(({ id, status }) => ({ id, status })), [{ id: GRUND, status: "resolved" }]);
});

test("Ein unbekannter Laufname scheitert und nennt den falschen und die bekannten Namen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = await starteMitBeendetemAusfall(t);
  await assert.rejects(srv.hintergrund.starte("outage-recovry"), ({ message }) => {
    for (const name of ["outage-recovry", "outage-recovery", "outage-hold-escalation", "aufbewahrung"])
      assert.ok(message.includes(name), `die Meldung nennt ${name}: ${message}`);
    return true;
  });
});

test("Scheitert eine Runde, auf die der Fristen-Lauf selbst nicht wartet, erfährt der Aufrufer die Meldung der Datenbank, und nach der Behebung gelingt der nächste Lauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank();
  t.after(() => srv.stop());
  await srv.hintergrund.anhalten();
  await srv.sql("ALTER TABLE leitung_auflegen RENAME TO leitung_auflegen_weg");
  await assert.rejects(srv.hintergrund.starte("fristen"), { message: 'relation "leitung_auflegen" does not exist' });

  await srv.sql("ALTER TABLE leitung_auflegen_weg RENAME TO leitung_auflegen");
  await assert.doesNotReject(srv.hintergrund.starte("fristen"));
});
