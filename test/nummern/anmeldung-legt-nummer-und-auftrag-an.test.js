import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ABO_BEENDEN,
  AUFTRAEGE,
  AUFTRAG_FREIGEBEN,
  AUFTRAG_SPERREN,
  E164,
  MANDANT,
  LESEAUSFAELLE,
  NUMMERN,
  NUMMER_ID,
  aufbau,
  eineGekaufteNummer,
} from "./zwei-server-hilfen.js";

const NICHT_GESPEICHERT = { status: 503, error: "persistence_failed" };

async function nichtsAngelegt({ lesen, telnyx }) {
  assert.deepEqual(await lesen(NUMMERN), []);
  assert.deepEqual(await lesen(AUFTRAEGE), []);
  assert.equal(telnyx.anfragen, 0, "der Anbieter wird nicht gefragt");
}

const NAECHSTE_ANSTOESSE = [
  ["die naechste Anmeldung", (server) => server.anmelden()],
  ["der naechste Anstoss", (server) => server.ausloesen()],
];

for (const [anlass, starten] of NAECHSTE_ANSTOESSE) {
  test(`Laesst sich der Auftrag bei der Anmeldung nicht anlegen, bleibt auch keine Nummer zurueck, und ${anlass} kauft genau eine`, async (t) => {
    const umgebung = await aufbau(t);
    const a = await umgebung.server();
    await umgebung.ausfuehren(AUFTRAG_SPERREN);

    const gescheitert = await a.anmelden();
    await a.abarbeiten();

    assert.deepEqual(gescheitert, NICHT_GESPEICHERT);
    await nichtsAngelegt(umgebung);

    await umgebung.ausfuehren(AUFTRAG_FREIGEBEN);
    const gelungen = await starten(a);
    await a.abarbeiten();
    assert.equal(gelungen.status, 200, JSON.stringify(gelungen));
    await eineGekaufteNummer(umgebung, gelungen);
  });
}

test("Faellt nur die Warteschlange aus, nachdem Nummer und Auftrag angelegt sind, setzt der naechste Anstoss sie fort und kauft genau eine Nummer", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  a.stoerung.warteschlange = true;

  assert.deepEqual(await a.anmelden(), NICHT_GESPEICHERT);
  const [{ id: numberId }] = await umgebung.lesen(NUMMERN);

  a.stoerung.warteschlange = false;
  const fortgesetzt = await a.ausloesen();
  await a.abarbeiten();
  assert.equal(fortgesetzt.status, 200, JSON.stringify(fortgesetzt));
  assert.equal(fortgesetzt.numberId, numberId, "dieselbe Nummer, keine zweite");
  await eineGekaufteNummer(umgebung, fortgesetzt);
});

test("Hat Server A den Kunden angemeldet, sieht Server B dessen Nummer und lehnt eine zweite Anmeldung mit tenant_cap ab", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const b = await umgebung.server();

  const angemeldet = await a.anmelden();
  assert.equal(angemeldet.status, 200);
  assert.equal(angemeldet.provisioning, "queued");
  assert.equal(typeof angemeldet.jobId, "string");
  assert.deepEqual(await b.anmelden(), { status: 409, error: "tenant_cap" });
  await a.abarbeiten();
  await b.abarbeiten();

  await eineGekaufteNummer(umgebung, angemeldet);
});

test("Kommt die Anmeldung desselben Kunden auf zwei Servern gleichzeitig an, gelingt eine, die andere bekommt tenant_cap", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const b = await umgebung.server();

  const antworten = await Promise.all([a.anmelden(), b.anmelden()]);
  await Promise.all([a.abarbeiten(), b.abarbeiten()]);

  const [angemeldet, abgelehnt] = antworten.sort((eine, andere) => eine.status - andere.status);
  assert.equal(angemeldet.status, 200);
  assert.deepEqual(abgelehnt, { status: 409, error: "tenant_cap" });
  await eineGekaufteNummer(umgebung, angemeldet);
});

test("Meldet sich ein ganz neuer Kunde an, wird fuer ihn genau eine Nummer gekauft", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();

  const angemeldet = await a.anmelden({ tenantId: "t_ganz_neu" });
  await a.abarbeiten();

  assert.equal(angemeldet.status, 200, JSON.stringify(angemeldet));
  assert.equal(angemeldet.provisioning, "queued");
  assert.deepEqual(umgebung.telnyx.bestellungen, [`hermes-${angemeldet.numberId}`]);
});

test("Ist der Nummernkauf abgeschaltet, legt die Anmeldung eine Nummer ohne Auftrag an und kauft nichts", async (t) => {
  const umgebung = await aufbau(t, { provisioningEnabled: false });
  const a = await umgebung.server();

  const antwort = await a.anmelden();
  await a.abarbeiten();

  const [{ id: numberId }] = await umgebung.lesen(NUMMERN);
  assert.deepEqual(antwort, { status: 200, tenantId: MANDANT, numberId, country: "US", provisioning: "disabled" });
  assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: antwort.numberId, status: "provisioning" }]);
  assert.deepEqual(await umgebung.lesen(AUFTRAEGE), [], "ein Auftrag wuerde spaeter gekauft");
  assert.equal(umgebung.telnyx.anfragen, 0);
});

test("Hat Server A das Abo beendet, bekommt der Kunde durch eine Anmeldung auf Server B keine neue Nummer", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
  const b = await umgebung.server();
  await umgebung.ausfuehren(ABO_BEENDEN);

  const antwort = await b.anmelden();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 403, error: "tenant_inactive" });
  await nichtsAngelegt(umgebung);
});

for (const [was, ausfall] of LESEAUSFAELLE) {
  test(`Sind ${was} nicht lesbar, antwortet die Anmeldung mit persistence_failed, legt nichts an und fragt den Anbieter nichts`, async (t) => {
    const umgebung = await aufbau(t);
    const b = await umgebung.server();
    const stoerung = await umgebung.stoere(ausfall);

    const antwort = await b.anmelden();
    await b.abarbeiten();
    await stoerung.beheben();

    assert.deepEqual(antwort, NICHT_GESPEICHERT);
    await nichtsAngelegt(umgebung);
  });
}

const KUNDENDATEN = `SELECT country, timezone, owner_name, first_name FROM tenant WHERE id = '${MANDANT}'`;
const KUNDE_IN_DEN_USA = { country: "US", timezone: "America/New_York", owner_name: null, first_name: null };
const ANGABEN_AUS_DEUTSCHLAND = { country: "DE", firstName: "Ada", lastName: "Lovelace" };
const KUNDE_IN_DEUTSCHLAND = {
  country: "DE",
  timezone: "Europe/Berlin",
  owner_name: "Ada Lovelace",
  first_name: "Ada",
};
const ZEITZONE_USA = `UPDATE tenant SET timezone = 'America/New_York' WHERE id = '${MANDANT}'`;

const nummerDesKunden = (umgebung) =>
  umgebung.anlegen({ numbers: [{ id: NUMMER_ID, tenantId: MANDANT, status: "active", e164: E164 }] });
const mandantIst = (status) => (umgebung) => umgebung.ausfuehren(`UPDATE tenant SET status = '${status}' WHERE id = '${MANDANT}'`);
const zahlenderKunde = (gesperrtSeit) => (umgebung) =>
  umgebung.ausfuehren(`UPDATE tenant SET status = 'suspended', abo_zustand = 'aktiv', suspended_at = ${gesperrtSeit} WHERE id = '${MANDANT}'`);

const ABLEHNUNGEN = [
  ["der Kunde schon seine Nummer hat", nummerDesKunden, { status: 409, error: "tenant_cap" }],
  ["der Kunde gesperrt ist", mandantIst("suspended"), { status: 403, error: "tenant_inactive" }],
  ["der Kunde geschlossen ist", mandantIst("closed"), { status: 403, error: "tenant_inactive" }],
  ["der Betreiber den zahlenden Kunden gesperrt hat", zahlenderKunde("'2026-12-01T08:00:00.000Z'"), { status: 403, error: "tenant_inactive" }],
];

for (const [grund, vorbereiten, abgelehnt] of ABLEHNUNGEN) {
  test(`Wird eine Anmeldung abgelehnt, weil ${grund}, bleiben Land, Zeitzone und Name des Kunden unveraendert`, async (t) => {
    const umgebung = await aufbau(t);
    await umgebung.ausfuehren(ZEITZONE_USA);
    await vorbereiten(umgebung);
    const a = await umgebung.server();

    const antwort = await a.anmelden(ANGABEN_AUS_DEUTSCHLAND);
    await a.abarbeiten();

    assert.deepEqual(antwort, abgelehnt);
    assert.deepEqual(await umgebung.lesen(KUNDENDATEN), [KUNDE_IN_DEN_USA]);
  });
}

test("Hat der Kunde bezahlt, ist aber noch nicht freigeschaltet, gelingt seine Anmeldung, und er bekommt genau eine Nummer", async (t) => {
  const umgebung = await aufbau(t);
  await zahlenderKunde("NULL")(umgebung);
  const a = await umgebung.server();

  const angemeldet = await a.anmelden();
  await a.abarbeiten();

  assert.equal(angemeldet.status, 200, JSON.stringify(angemeldet));
  await eineGekaufteNummer(umgebung, angemeldet);
});

test("Lassen sich die Kundendaten bei der Anmeldung nicht schreiben, bleibt keine Nummer zurueck, und die naechste Anmeldung schreibt sie und kauft genau eine", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.ausfuehren(ZEITZONE_USA);
  const a = await umgebung.server();
  const stoerung = await umgebung.stoere({ tabelle: "tenant", bei: "UPDATE", wenn: "NEW.owner_name IS DISTINCT FROM OLD.owner_name" });

  assert.deepEqual(await a.anmelden(ANGABEN_AUS_DEUTSCHLAND), NICHT_GESPEICHERT);
  await a.abarbeiten();
  await nichtsAngelegt(umgebung);

  await stoerung.beheben();
  const gelungen = await a.anmelden(ANGABEN_AUS_DEUTSCHLAND);
  await a.abarbeiten();
  assert.equal(gelungen.status, 200, JSON.stringify(gelungen));
  assert.deepEqual(await umgebung.lesen(KUNDENDATEN), [KUNDE_IN_DEUTSCHLAND]);
  await eineGekaufteNummer(umgebung, gelungen);
});
