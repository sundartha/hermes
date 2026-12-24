import assert from "node:assert/strict";
import { test } from "node:test";

import { GLOBAL_CAP_REASON } from "../../src/begriffe/nummern-vergabe.ts";
import {
  ABO_BEENDEN,
  AUFTRAG_FREIGEBEN,
  AUFTRAG_ID,
  AUFTRAG_SPERREN,
  E164,
  FREMDER_MANDANT,
  LESEAUSFAELLE,
  MANDANT,
  NUMMER_ID,
  NUMMERN,
  OFFENER_KAUF,
  VERMERK,
  aufbau,
  eineGekaufteNummer,
} from "./zwei-server-hilfen.js";

test("Hat Server A fuer den Kunden gekauft, lehnt Server B den Anstoss mit already_provisioned ab und fragt den Anbieter nichts", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const b = await umgebung.server();
  const gekauft = await a.ausloesen();
  await a.abarbeiten();
  const { anfragen } = umgebung.telnyx;

  assert.deepEqual(await b.ausloesen(), { status: 409, error: "already_provisioned" });
  await b.abarbeiten();

  assert.equal(umgebung.telnyx.anfragen, anfragen);
  await eineGekaufteNummer(umgebung, gekauft);
});

test("Hat Server A Nummer und Auftrag angelegt und nicht gekauft, setzt Server B genau diesen Kauf fort", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  await umgebung.anlegen(OFFENER_KAUF);

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 200, tenantId: MANDANT, numberId: NUMMER_ID, reason: "redrive", jobId: AUFTRAG_ID });
  await eineGekaufteNummer(umgebung, antwort);
});

test("Hat Server A den Kauf aufgegeben, kauft Server B fuer diesen Kunden nicht", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  await umgebung.anlegen({ numbers: [{ ...OFFENER_KAUF.numbers[0], status: "failed" }] });
  await umgebung.ausfuehren("UPDATE number SET kauf_aufgegeben_at = now()");

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 400, error: "nummernkauf_aufgegeben" });
  assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: NUMMER_ID, status: "failed" }]);
  assert.equal(umgebung.telnyx.anfragen, 0);
});

test("Ist die Plattformgrenze durch Nummern erreicht, die Server B nicht kennt, antwortet er mit global_cap, vermerkt es am Mandanten und legt keine Nummer an", async (t) => {
  const umgebung = await aufbau(t, { maxNumbers: 1 });
  const b = await umgebung.server();
  await umgebung.anlegen({ numbers: [{ id: "num_fremd", tenantId: FREMDER_MANDANT, status: "active", e164: E164 }] }, FREMDER_MANDANT);

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 429, error: "global_cap" });
  assert.deepEqual(await umgebung.lesen(VERMERK), [{ grund: "global_cap", mit_zeitpunkt: true }]);
  assert.deepEqual(await umgebung.lesen(NUMMERN), []);
  assert.equal(umgebung.telnyx.anfragen, 0);
});

test("Laesst sich der Auftrag nicht anlegen, bleibt auch keine Nummer zurueck, und der naechste Anstoss kauft genau eine", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  await umgebung.ausfuehren(AUFTRAG_SPERREN);

  const gescheitert = await a.ausloesen();
  await a.abarbeiten();

  assert.deepEqual(gescheitert, { status: 503, error: "persist_error" });
  assert.deepEqual(await umgebung.lesen(NUMMERN), [], "eine Nummer ohne Auftrag wuerde nie gekauft");
  assert.equal(umgebung.telnyx.anfragen, 0);

  await umgebung.ausfuehren(AUFTRAG_FREIGEBEN);
  const gelungen = await a.ausloesen();
  await a.abarbeiten();
  assert.equal(gelungen.status, 200);
  await eineGekaufteNummer(umgebung, gelungen);
});

for (const [was, bei] of LESEAUSFAELLE) {
  test(`Sind ${was} nicht lesbar, antwortet der Anstoss mit persist_error, legt nichts an und fragt den Anbieter nichts`, async (t) => {
    const umgebung = await aufbau(t);
    const b = await umgebung.server();
    await umgebung.anlegen(OFFENER_KAUF);
    b.stoerung.bei = bei;

    const antwort = await b.ausloesen();
    await b.abarbeiten();

    assert.deepEqual(antwort, { status: 503, error: "persist_error" });
    assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: NUMMER_ID, status: "provisioning" }]);
    assert.equal(umgebung.telnyx.anfragen, 0);
  });
}

test("Loesen zwei Server gleichzeitig aus, gibt es eine Nummer, einen Auftrag und eine Bestellung", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const b = await umgebung.server();

  const antworten = await Promise.all([a.ausloesen(), b.ausloesen()]);
  await Promise.all([a.abarbeiten(), b.abarbeiten()]);

  const [neu, ...weitere] = antworten.filter(({ reason }) => reason === "queued");
  assert.deepEqual(weitere, [], JSON.stringify(antworten));
  await eineGekaufteNummer(umgebung, neu);
});

const KAUFANLAESSE = [
  ["der Anstoss", (server) => server.ausloesen()],
  ["der Stundenabgleich", (server) => server.stundenabgleich()],
];

for (const [anlass, starten] of KAUFANLAESSE) {
  test(`Hat Server A das Abo beendet und die Nummer freigegeben, kauft ${anlass} auf Server B keine neue Nummer`, async (t) => {
    const umgebung = await aufbau(t);
    await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
    await umgebung.anlegen({ numbers: [{ ...OFFENER_KAUF.numbers[0], status: "active", e164: E164 }] });
    const b = await umgebung.server();
    await umgebung.ausfuehren(`
      ${ABO_BEENDEN}
      UPDATE number SET status = 'released', e164 = NULL;`);

    await starten(b);
    await b.abarbeiten();

    assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: NUMMER_ID, status: "released" }], "fuer ein beendetes Abo entsteht keine neue Nummer");
    assert.equal(umgebung.telnyx.anfragen, 0);
  });
}

const FORTSETZUNGEN = [
  ["der Anstoss", (server) => server.ausloesen()],
  ["der stuendliche Abgleich offener Bestellungen", (server) => server.bestellungsabgleich()],
];

for (const [anlass, starten] of FORTSETZUNGEN) {
  test(`Endet das Abo, waehrend ein Kauf noch offen ist, setzt ${anlass} auf Server B diesen Kauf nicht fort`, async (t) => {
    const umgebung = await aufbau(t);
    await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
    const b = await umgebung.server();
    await umgebung.anlegen(OFFENER_KAUF);
    await umgebung.ausfuehren(ABO_BEENDEN);

    await starten(b);
    await b.abarbeiten();

    assert.deepEqual(umgebung.telnyx.bestellungen, [], "fuer ein beendetes Abo wird keine Nummer bestellt");
    assert.equal(umgebung.telnyx.anfragen, 0);
    assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: NUMMER_ID, status: "provisioning" }]);
  });
}

test("Der stuendliche Abgleich offener Bestellungen setzt den offenen Kauf eines aktiven Kunden fort", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
  const b = await umgebung.server();
  await umgebung.anlegen(OFFENER_KAUF);

  await b.bestellungsabgleich();
  await b.abarbeiten();

  await eineGekaufteNummer(umgebung, { numberId: NUMMER_ID, jobId: AUFTRAG_ID });
});

test("Schreibt der Server einen Kaufvermerk an den Kunden, waehrend der Anstoss sein beendetes Abo liest, wird trotzdem keine Nummer gekauft", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
  const b = await umgebung.server();
  await umgebung.ausfuehren(ABO_BEENDEN);
  b.kaufvermerkWaehrendDesLesens(GLOBAL_CAP_REASON);

  await b.ausloesen();
  await b.abarbeiten();

  const [{ vermerk }] = await umgebung.lesen(`SELECT number_provision_skip_reason AS vermerk FROM tenant WHERE id = '${MANDANT}'`);
  assert.equal(vermerk, GLOBAL_CAP_REASON, "Testaufbau: die Aenderung lief waehrend des Lesens");
  assert.deepEqual(await umgebung.lesen(NUMMERN), [], "fuer ein beendetes Abo entsteht keine Nummer");
  assert.equal(umgebung.telnyx.anfragen, 0);
});

test("Kommt die Anmeldung an, waehrend der Anstoss die Nummer desselben Kunden anlegt, bleibt es bei einer Nummer", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const anmeldung = a.waehrendDerNummernanlage(a.anmelden);

  const angestossen = await a.ausloesen();
  assert.deepEqual(await anmeldung, { status: 409, error: "tenant_cap" });
  await a.abarbeiten();

  assert.equal(angestossen.status, 200);
  await eineGekaufteNummer(umgebung, angestossen);
});

test("Kommt der Anstoss an, waehrend die Anmeldung die Nummer desselben Kunden anlegt, bleibt es bei einer Nummer", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const anstoss = a.waehrendDerNummernanlage(a.ausloesen);

  const angemeldet = await a.anmelden();
  await anstoss;
  await a.abarbeiten();

  assert.equal(angemeldet.status, 200);
  await eineGekaufteNummer(umgebung, angemeldet);
});

const VERMERK_SPERREN = `
  CREATE FUNCTION test_vermerk_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: Vermerk gesperrt'; END $$;
  CREATE TRIGGER test_vermerk_sperre BEFORE UPDATE OF number_provision_skip_reason ON tenant FOR EACH ROW EXECUTE FUNCTION test_vermerk_sperre();`;

const VERMERK_AUSFAELLE = [
  ["der Kauf an der Plattformgrenze", { maxNumbers: 0 }, { status: 429, error: "global_cap" }],
  ["der gelungene Kauf", {}, { status: 200, reason: "queued" }],
];

for (const [kauf, grenzen, { status, ...kennung }] of VERMERK_AUSFAELLE) {
  test(`Laesst sich der Kaufvermerk nicht schreiben, antwortet ${kauf} wie sonst, und der Fehler steht im Log`, async (t) => {
    const umgebung = await aufbau(t, grenzen);
    const a = await umgebung.server();
    await umgebung.ausfuehren(VERMERK_SPERREN);

    const antwort = await a.ausloesen();
    await a.abarbeiten();

    assert.equal(antwort.status, status, JSON.stringify(antwort));
    for (const [feld, wert] of Object.entries(kennung)) assert.equal(antwort[feld], wert);
    const { calls: aufrufe } = console.error.mock;
    const log = aufrufe.map(({ arguments: teile }) => teile.map(String).join(" "));
    assert.ok(log.some((zeile) => zeile.includes("Vermerk gesperrt")), `der Fehler fehlt im Log: ${log.join("\n")}`);
  });
}
