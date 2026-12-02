import assert from "node:assert/strict";
import { test } from "node:test";
import { env } from "node:process";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitHermesAufPostgres } from "./hermes-mit-postgres.js";

const UNERREICHBARE_INSTANZ = Object.freeze({ host: "unerreichbar.agent.test", url: "http://127.0.0.1:1" });

function laufMitAuflegenInsLeere(t, anruf, pruefe) {
  return mitHermesAufPostgres(t, {}, async ({ srv, anbieter }) => {
    anbieter.verbinde(UNERREICHBARE_INSTANZ);
    await abrufMitFrist(`${anbieter.url}/v2/calls/cc_callee_${anruf}/actions/hangup`, { method: "POST", body: "{}" });
    pruefe(srv);
  });
}

test("Probe Vorlauf: ein gruener Lauf mit Hermes auf Postgres und gescheitertem Auflegen", async (t) => {
  await laufMitAuflegenInsLeere(t, "vorlauf", (srv) => assert.ok(srv.port));
});

test("Probe Hauptlauf: Hermes auf Postgres, Ausgang laut PROBE_AUSGANG", async (t) => {
  await laufMitAuflegenInsLeere(t, "hauptlauf", (srv) => {
    console.log(`PROBE-PORT ${srv.port}`);
    assert.equal(env.PROBE_AUSGANG, "gruen");
  });
});
