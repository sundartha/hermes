import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufPglite } from "../pg-helpers.js";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "./antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const WARTEZEIT_MS = 20_000;
const ANRUF = "call_vor_dem_neustart";

const bestand = () => seedState({ calls: [seedCall({ id: ANRUF, goal: "Ziel vor dem Neustart" })] });

const aufMandant = (hermes, pfad, method = "GET") =>
  abrufMitFrist(`${hermes.localUrl}${pfad}`, { method, headers: { "x-internal-tenant": BOOTSTRAP_TENANT_ID } }, { wartezeitMs: WARTEZEIT_MS });

const status = async (hermes) => (await hermes.sql("SELECT status FROM call WHERE id = $1", [ANRUF])).rows;

test("neustart: der Bestand beim Stopp steht in der zweiten Instanz, auch eine Schreibwirkung der ersten", async () => {
  const erste = await starteHermesAufPglite({ seed: bestand() });
  let zweite = null;
  try {
    assert.equal((await aufMandant(erste, `/api/calls/${ANRUF}/cancel`, "POST")).status, HTTP_OK);
    zweite = await erste.neustart();
    assert.notEqual(zweite.port, undefined);
    assert.deepEqual(await status(zweite), [{ status: "cancelled" }]);
    const antwort = await aufMandant(zweite, `/api/calls/${ANRUF}`);
    assert.equal(antwort.status, HTTP_OK);
    assert.equal((await antwort.json()).goal, "Ziel vor dem Neustart");
    const { calls } = await zweite.leseSpeicher();
    assert.equal(calls.filter((anruf) => anruf.id === ANRUF).length, 1);
  } finally {
    await zweite?.stop();
    await erste.stop();
  }
});

test("neustart: die erste Instanz ist danach beendet", async () => {
  const erste = await starteHermesAufPglite({ seed: bestand() });
  const zweite = await erste.neustart();
  try {
    assert.notEqual(erste.child.exitCode ?? erste.child.signalCode, null);
    assert.equal(zweite.child.exitCode, null);
    assert.notEqual(zweite.child.pid, erste.child.pid);
  } finally {
    await zweite.stop();
  }
});

test("neustart: der Bestand bleibt ueber zwei Neustarts erhalten und die Nummer des Inhabers wird nicht doppelt", async () => {
  const erste = await starteHermesAufPglite({ seed: bestand() });
  const zweite = await erste.neustart();
  const nummernZweite = (await zweite.sql("SELECT id FROM number ORDER BY id")).rows;
  const dritte = await zweite.neustart();
  try {
    assert.deepEqual(await status(dritte), [{ status: "active" }]);
    const nummern = (await dritte.sql("SELECT id FROM number ORDER BY id")).rows;
    assert.deepEqual(nummern, nummernZweite);
    assert.equal(new Set(nummern.map((zeile) => zeile.id)).size, nummern.length);
  } finally {
    await dritte.stop();
  }
});

test("Gegenprobe ohne neustart: eine zweite Instanz mit eigenem Start hat den Anruf der ersten nicht", async () => {
  const erste = await starteHermesAufPglite({ seed: bestand() });
  const zweite = await starteHermesAufPglite();
  try {
    assert.deepEqual(await status(erste), [{ status: "active" }]);
    assert.deepEqual(await status(zweite), []);
    assert.equal((await aufMandant(zweite, `/api/calls/${ANRUF}`)).status, HTTP_NICHT_GEFUNDEN);
  } finally {
    await zweite.stop();
    await erste.stop();
  }
});
