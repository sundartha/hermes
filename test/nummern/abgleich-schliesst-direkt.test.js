import assert from "node:assert/strict";
import { test } from "node:test";

import { sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { AUFTRAG_ID, FREMDER_MANDANT, MANDANT, NUMMERN, NUMMER_ID, aufbau } from "./zwei-server-hilfen.js";

const AUSGEFALLEN = "a-host:ausgefallen";
const FREMDE_NUMMER = "num_fremd";
const FREMDER_AUFTRAG = "job_fremd";
const AUFTRAG_SCHREIBEN = /^\s*UPDATE provisioning_job\b/;
const AUFTRAGSZEILEN = "SELECT id, status, instanz, attempts FROM provisioning_job";

const SCHLIESSEN_SPERREN = `
  CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_sperre BEFORE UPDATE ON provisioning_job FOR EACH ROW WHEN (NEW.tenant_id = '${MANDANT}') EXECUTE FUNCTION test_sperre();`;

const KUNDE_SPERREN = "UPDATE tenant SET status = 'suspended', suspended_at = now(), stand = stand + 1";
const KUNDE_FREIGEBEN = "UPDATE tenant SET status = 'active', suspended_at = NULL, stand = stand + 1";
const KARTE_HINTERLEGEN = "UPDATE tenant SET kyc_level = 'card'";
const nurKunde = (sql, tenantId) => `${sql} WHERE id = '${tenantId}'`;

const bestandMit = ({ tenantId, numberId, jobId, status, instanz = AUSGEFALLEN }) => ({
  numbers: [{ id: numberId, tenantId, status, country: "US" }],
  provisioningJobs: [{ id: jobId, tenantId, numberId, instanz }],
});
const eigenerBestand = (status) => bestandMit({ tenantId: MANDANT, numberId: NUMMER_ID, jobId: AUFTRAG_ID, status });
const fremderBestand = (status) => bestandMit({ tenantId: FREMDER_MANDANT, numberId: FREMDE_NUMMER, jobId: FREMDER_AUFTRAG, status });

async function kundenOhneAuftrag({ ausfuehren }) {
  for (const id of ["t_ohne_auftrag_1", "t_ohne_auftrag_2", "t_ohne_auftrag_3"])
    await ausfuehren(`INSERT INTO tenant (id, status, kyc_level, country) VALUES ('${id}', 'active', 'card', 'US')`, id);
}

async function zweiKundenWartenAufIhreNummer({ telnyx, ausfuehren, anlegen }) {
  await anlegen(eigenerBestand("provisioning"));
  await anlegen(fremderBestand("provisioning"), FREMDER_MANDANT);
  await ausfuehren(nurKunde(KARTE_HINTERLEGEN, FREMDER_MANDANT), FREMDER_MANDANT);
  let suchen = 0;
  const beiSuche = async () => {
    suchen += 1;
    Object.assign(telnyx, { angebote: [{ e164: `+1202555017${suchen}` }] });
  };
  Object.assign(telnyx, { beiSuche });
}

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

test("Laesst sich der Auftrag eines Kunden nicht schliessen, wird der des naechsten Kunden trotzdem geschlossen", async (t) => {
  const { telnyx, server, ausfuehren, anlegen } = await aufbau(t);
  const b = await server();
  await anlegen(eigenerBestand("active"));
  await anlegen(fremderBestand("active"), FREMDER_MANDANT);
  await ausfuehren(SCHLIESSEN_SPERREN);

  await b.offeneAuftraegeAbgleichen();
  await b.abarbeiten();

  assert.deepEqual(await b.auftraege(), [{ id: AUFTRAG_ID, status: "queued" }]);
  assert.deepEqual(await b.auftraege(FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, status: "done" }], "der Fehler beim ersten Kunden haelt den zweiten nicht auf");
  assert.equal(telnyx.anfragen, 0);
});

const NICHT_LESBAR = [
  ["die Kunden mit offenen Auftraegen", sucheUeberAlleKunden("provisioning_job")],
  ["die Auftraege eines Kunden", { tabelle: "provisioning_job", bei: "lesen", wenn: "current_setting('role') <> 'hermes_system_leser'" }],
  ["die Nummern zu den Auftraegen", { tabelle: "number", bei: "lesen" }],
  ["die Kundendaten zu den Auftraegen", { tabelle: "tenant", bei: "lesen" }],
];

for (const [was, stoerung] of NICHT_LESBAR)
  test(`Sind ${was} nicht lesbar, uebernimmt, schliesst und bestellt der Abgleich nichts, der naechste Abgleich holt beides nach`, async (t) => {
    const { telnyx, server, lesen, anlegen, stoere } = await aufbau(t);
    const b = await server();
    await anlegen(eigenerBestand("provisioning"));
    await anlegen(fremderBestand("active"), FREMDER_MANDANT);
    const { beheben } = await stoere(stoerung);

    await b.offeneAuftraegeAbgleichen();
    await b.abarbeiten();
    await beheben();

    const unberuehrt = { status: "queued", instanz: AUSGEFALLEN, attempts: 0 };
    assert.deepEqual(await lesen(AUFTRAGSZEILEN), [{ id: AUFTRAG_ID, ...unberuehrt }]);
    assert.deepEqual(await lesen(AUFTRAGSZEILEN, FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, ...unberuehrt }]);
    assert.equal(telnyx.anfragen, 0, "ohne lesbaren Stand geht nichts an den Anbieter");

    await b.offeneAuftraegeAbgleichen();
    await b.abarbeiten();

    assert.deepEqual(await b.auftraege(), [{ id: AUFTRAG_ID, status: "done" }]);
    assert.deepEqual(await b.auftraege(FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, status: "done" }]);
    assert.deepEqual(telnyx.bestellungen, [`hermes-${NUMMER_ID}`], "bestellt wird nur die offene Nummer, und nur einmal");
  });

for (const [lage, bestand] of [
  ["Ist kein Auftrag offen", null],
  ["Sind nur Auftraege der eigenen Instanz offen", bestandMit({ tenantId: MANDANT, numberId: NUMMER_ID, jobId: AUFTRAG_ID, status: "provisioning", instanz: null })],
])
  test(`${lage}, bestellt der Abgleich nichts und laesst die Auftraege unveraendert`, async (t) => {
    const umgebung = await aufbau(t);
    const b = await umgebung.server();
    await kundenOhneAuftrag(umgebung);
    if (bestand) await umgebung.anlegen(bestand);

    const vorher = await umgebung.lesen(AUFTRAGSZEILEN);

    await b.offeneAuftraegeAbgleichen();
    await b.abarbeiten();

    assert.deepEqual(await umgebung.lesen(AUFTRAGSZEILEN), vorher);
    assert.equal(umgebung.telnyx.anfragen, 0);
  });

test("Sind Auftraege zweier Kunden liegen geblieben, bestellt der Abgleich fuer beide genau einmal und fuer Kunden ohne offenen Auftrag nichts", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  await kundenOhneAuftrag(umgebung);
  await zweiKundenWartenAufIhreNummer(umgebung);

  await b.offeneAuftraegeAbgleichen();
  await b.abarbeiten();

  assert.deepEqual(umgebung.telnyx.bestellungen.toSorted(), [`hermes-${NUMMER_ID}`, `hermes-${FREMDE_NUMMER}`].toSorted());
  assert.deepEqual(await b.auftraege(), [{ id: AUFTRAG_ID, status: "done" }]);
  assert.deepEqual(await b.auftraege(FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, status: "done" }]);
});

test("Der Auftrag eines gesperrten Kunden wartet ohne Bestellung, der eines aktiven laeuft durch, und nach der Freigabe wird genau einmal bestellt", async (t) => {
  const umgebung = await aufbau(t);
  const { telnyx, ausfuehren } = umgebung;
  const b = await umgebung.server();
  await zweiKundenWartenAufIhreNummer(umgebung);
  await ausfuehren(nurKunde(KUNDE_SPERREN, FREMDER_MANDANT), FREMDER_MANDANT);

  await b.offeneAuftraegeAbgleichen();
  await b.abarbeiten();

  assert.deepEqual(telnyx.bestellungen, [`hermes-${NUMMER_ID}`], "bestellt wird nur fuer den aktiven Kunden");
  assert.deepEqual(await b.auftraege(), [{ id: AUFTRAG_ID, status: "done" }]);
  assert.deepEqual(await b.auftraege(FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, status: "queued" }]);

  await ausfuehren(nurKunde(KUNDE_FREIGEBEN, FREMDER_MANDANT), FREMDER_MANDANT);
  await b.offeneAuftraegeAbgleichen();
  await b.abarbeiten();
  await b.offeneAuftraegeAbgleichen();
  await b.abarbeiten();

  assert.deepEqual(telnyx.bestellungen, [`hermes-${NUMMER_ID}`, `hermes-${FREMDE_NUMMER}`]);
  assert.deepEqual(await b.auftraege(FREMDER_MANDANT), [{ id: FREMDER_AUFTRAG, status: "done" }]);
});
