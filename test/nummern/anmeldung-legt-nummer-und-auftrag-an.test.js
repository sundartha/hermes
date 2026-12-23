import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ABO_BEENDEN,
  AUFTRAEGE,
  AUFTRAG_FREIGEBEN,
  AUFTRAG_SPERREN,
  E164,
  FREMDER_MANDANT,
  LESEAUSFAELLE,
  NUMMERN,
  VERMERK,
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

test("Ist die Plattformgrenze durch Nummern erreicht, die Server B nicht kennt, antwortet die Anmeldung mit global_cap, vermerkt es am Mandanten und legt keine Nummer an", async (t) => {
  const umgebung = await aufbau(t, { maxNumbers: 1 });
  const b = await umgebung.server();
  await umgebung.anlegen({ numbers: [{ id: "num_fremd", tenantId: FREMDER_MANDANT, status: "active", e164: E164 }] }, FREMDER_MANDANT);

  const antwort = await b.anmelden();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 429, error: "global_cap" });
  assert.deepEqual(await umgebung.lesen(VERMERK), [{ grund: "global_cap", mit_zeitpunkt: true }]);
  await nichtsAngelegt(umgebung);
});

test("Ist der Nummernkauf abgeschaltet, legt die Anmeldung eine Nummer ohne Auftrag an und kauft nichts", async (t) => {
  const umgebung = await aufbau(t, { provisioningEnabled: false });
  const a = await umgebung.server();

  const antwort = await a.anmelden();
  await a.abarbeiten();

  assert.equal(antwort.provisioning, "disabled");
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

for (const [was, bei] of LESEAUSFAELLE) {
  test(`Sind ${was} nicht lesbar, antwortet die Anmeldung mit persistence_failed, legt nichts an und fragt den Anbieter nichts`, async (t) => {
    const umgebung = await aufbau(t);
    const b = await umgebung.server();
    b.stoerung.bei = bei;

    const antwort = await b.anmelden();
    await b.abarbeiten();

    assert.deepEqual(antwort, NICHT_GESPEICHERT);
    await nichtsAngelegt(umgebung);
  });
}
