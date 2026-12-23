import assert from "node:assert/strict";
import { test } from "node:test";

import { AUFTRAG_ID, FREMDER_MANDANT, MANDANT, NUMMERN, NUMMER_ID, aufbau } from "./zwei-server-hilfen.js";

const AUSGEFALLEN = "a-host:ausgefallen";
const FREMDE_NUMMER = "num_fremd";
const FREMDER_AUFTRAG = "job_fremd";
const AUFTRAG_SCHREIBEN = /^\s*UPDATE provisioning_job\b/;
const AUFTRAGSZEILEN = "SELECT id, status, instanz, attempts FROM provisioning_job";

const SCHLIESSEN_SPERREN = `
  CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_sperre BEFORE UPDATE ON provisioning_job FOR EACH ROW WHEN (NEW.tenant_id = '${MANDANT}') EXECUTE FUNCTION test_sperre();`;

const bestandMit = ({ tenantId, numberId, jobId, status }) => ({
  numbers: [{ id: numberId, tenantId, status, country: "US" }],
  provisioningJobs: [{ id: jobId, tenantId, numberId, instanz: AUSGEFALLEN }],
});
const eigenerBestand = (status) => bestandMit({ tenantId: MANDANT, numberId: NUMMER_ID, jobId: AUFTRAG_ID, status });
const fremderBestand = (status) => bestandMit({ tenantId: FREMDER_MANDANT, numberId: FREMDE_NUMMER, jobId: FREMDER_AUFTRAG, status });

test("Faellt Server A nach dem Kauf aus, bevor der Auftrag abgeschlossen ist, schliesst der Abgleich von B ihn ohne Bestellung, und jeder Server liest das sofort", async (t) => {
  const { telnyx, server, lesen } = await aufbau(t);
  const [a, b, c] = [await server(), await server(), await server()];
  a.stoerung.bei = AUFTRAG_SCHREIBEN;
  const antwort = await a.ausloesen();
  await a.abarbeiten();
  assert.deepEqual(await lesen(NUMMERN), [{ id: antwort.numberId, status: "active" }], "Aufbau: A hat gekauft");
  assert.deepEqual(await c.auftraege(), [{ id: antwort.jobId, status: "queued" }], "Aufbau: A hat den Auftrag nicht mehr abgeschlossen");
  const anfragenVonA = telnyx.anfragen;

  await b.offeneAuftraegeAbgleichen();
  const gelesen = [await b.auftraege(), await c.auftraege()];
  await b.abarbeiten();

  const erledigt = [{ id: antwort.jobId, status: "done" }];
  assert.deepEqual(gelesen, [erledigt, erledigt], "der Auftrag einer gekauften Nummer ist nach dem Abgleich fuer alle Server erledigt");
  assert.equal(telnyx.anfragen, anfragenVonA, "der Abgleich fragt den Anbieter nichts");
  assert.deepEqual(telnyx.bestellungen, [`hermes-${antwort.numberId}`], "es bleibt bei der Bestellung von A");
});

test("Laesst sich der Auftrag eines Kunden nicht schliessen, wird der des naechsten Kunden trotzdem geschlossen und der Fehlschlag einmal mit dem Kunden gemeldet", async (t) => {
  const { telnyx, server, ausfuehren, anlegen } = await aufbau(t);
  const b = await server();
  await anlegen(eigenerBestand("active"));
  await anlegen(fremderBestand("active"), FREMDER_MANDANT);
  await ausfuehren(SCHLIESSEN_SPERREN);

  await b.offeneAuftraegeAbgleichen();
  await b.abarbeiten();

  assert.deepEqual(await b.auftraege(), [{ id: AUFTRAG_ID, status: "queued" }]);
  assert.deepEqual(await b.auftraege(FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, status: "done" }], "der Fehler beim ersten Kunden haelt den zweiten nicht auf");
  const { calls: fehlermeldungen } = console.error.mock;
  const gemeldet = fehlermeldungen.map(({ arguments: teile }) => teile);
  assert.deepEqual(
    gemeldet.filter(([zeile]) => String(zeile).startsWith("[provision-reconcile]")),
    [[`[provision-reconcile] close: tenant=${MANDANT}`, "Testaufbau: gesperrt"]],
  );
  assert.equal(telnyx.anfragen, 0);
});

const NICHT_LESBAR = [
  ["das Verzeichnis der offenen Auftraege", /FROM offener_auftrag_schluessel\b/],
  ["die Auftraege", /^\s*SELECT[\s\S]*FROM provisioning_job\b/],
  ["die Nummern zu den Auftraegen", /^\s*SELECT[\s\S]*FROM number\b/],
];

for (const [was, abfrage] of NICHT_LESBAR)
  test(`Sind ${was} nicht lesbar, uebernimmt, schliesst und bestellt der Abgleich nichts, der naechste Abgleich holt beides nach`, async (t) => {
    const { telnyx, server, lesen, anlegen } = await aufbau(t);
    const b = await server();
    await anlegen(eigenerBestand("provisioning"));
    await anlegen(fremderBestand("active"), FREMDER_MANDANT);
    b.stoerung.bei = abfrage;

    await b.offeneAuftraegeAbgleichen();
    await b.abarbeiten();

    const unberuehrt = { status: "queued", instanz: AUSGEFALLEN, attempts: 0 };
    assert.deepEqual(await lesen(AUFTRAGSZEILEN), [{ id: AUFTRAG_ID, ...unberuehrt }]);
    assert.deepEqual(await lesen(AUFTRAGSZEILEN, FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, ...unberuehrt }]);
    assert.equal(telnyx.anfragen, 0, "ohne lesbaren Stand geht nichts an den Anbieter");

    b.stoerung.bei = null;
    await b.offeneAuftraegeAbgleichen();
    await b.abarbeiten();

    assert.deepEqual(await b.auftraege(), [{ id: AUFTRAG_ID, status: "done" }]);
    assert.deepEqual(await b.auftraege(FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, status: "done" }]);
    assert.deepEqual(telnyx.bestellungen, [`hermes-${NUMMER_ID}`], "bestellt wird nur die offene Nummer, und nur einmal");
  });
