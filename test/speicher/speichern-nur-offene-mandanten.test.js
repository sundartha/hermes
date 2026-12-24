import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const KLEINER_BESTAND = 10;
const GROSSER_BESTAND = 500;
const ZWEI_KUNDEN = 2;
const KUNDE_A = "t_offen_1";
const KUNDE_B = "t_offen_2";
const AUFTRAG_ALT = "queued";
const TRUNK_BELEG = Object.freeze({ nowIso: "2026-12-22T10:00:00.000Z", zugangFp: "fp_offen_mandanten" });

const MANDANTEN_ANLEGEN = `INSERT INTO tenant (id, status)
  SELECT 't_offen_' || g, 'active' FROM generate_series(1, $1::int) AS g`;
const NUMMERN_ANLEGEN = `INSERT INTO number (id, tenant_id, e164, provider, status)
  SELECT 'num_offen_' || g, 't_offen_' || g, '+4930900' || lpad(g::text, 5, '0'), 'telnyx', 'active'
  FROM generate_series(1, $1::int) AS g`;
const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const SCHREIB_ABFRAGE = /^\s*(INSERT|UPDATE)\b/i;
const NUMMERN_SCHREIBEN = /^\s*(INSERT\s+INTO|UPDATE)\s+(number|provisioning_job)\b/i;

const nummerVon = (tenantId) => tenantId.replace("t_offen_", "num_offen_");

function protokollierenderLaeufer(runner, protokoll) {
  return {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: (text, werte) => {
            protokoll.push({ text, werte: werte ?? [] });
            return client.query(text, werte);
          },
        }),
      ),
  };
}

async function bestand(anzahl) {
  const { db, runner } = await makePgTestStore();
  await db.query(MANDANTEN_ANLEGEN, [anzahl]);
  await db.query(NUMMERN_ANLEGEN, [anzahl]);
  const protokoll = [];
  const store = makePgStore(protokollierenderLaeufer(runner, protokoll));
  await store.init();
  return { db, runner, store, protokoll };
}

async function lese(db, { tenantId, sql, werte }) {
  await db.query(MANDANT_SETZEN, [tenantId]);
  return (await db.query(sql, werte)).rows;
}

const mitKennung = (abfrage, tenantId) => abfrage.werte.some((wert) => wert === tenantId);

const schreibtFuer = (abfragen, tenantId) =>
  abfragen.filter((abfrage) => SCHREIB_ABFRAGE.test(abfrage.text) && mitKennung(abfrage, tenantId));

async function speichern(store) {
  await store.save();
  await store.drainFlushes();
}

async function ueberFassade(store, protokoll) {
  await speicherBereiche(store).nummern.trunkBelegSetzen({ tenantId: KUNDE_A, numberId: nummerVon(KUNDE_A), ...TRUNK_BELEG });
  assert.equal(schreibtFuer(protokoll, KUNDE_A).length, 1, "die Nummer von Kunde A bekommt den Trunk-Beleg");
}

async function abfragenFuerEineNummer(anzahl) {
  const { db, store, protokoll } = await bestand(anzahl);
  protokoll.length = 0;
  await ueberFassade(store, protokoll);
  await speichern(store);
  return { protokoll: [...protokoll], kunden: (await db.query("SELECT id FROM tenant")).rows.map(({ id }) => id) };
}

function nurKundeA({ protokoll, kunden }) {
  const andere = new Set(kunden.filter((kennung) => kennung !== KUNDE_A && kennung !== BOOTSTRAP_TENANT_ID));
  return protokoll
    .filter(({ werte }) => werte.some((wert) => andere.has(wert)))
    .map(({ text, werte }) => `${text.trim().slice(0, 60)} ${JSON.stringify(werte)}`);
}

test("Kriterium 1: ein Speichervorgang fuer eine Nummer eines Kunden braucht bei 10 und bei 500 Kunden gleich viele Abfragen", async () => {
  const klein = await abfragenFuerEineNummer(KLEINER_BESTAND);
  const gross = await abfragenFuerEineNummer(GROSSER_BESTAND);

  assert.equal(
    gross.protokoll.length,
    klein.protokoll.length,
    `die Zahl der Abfragen haengt nicht von der Zahl der Kunden ab (bei 10 Kunden ${klein.protokoll.length}, bei 500 Kunden ${gross.protokoll.length})`,
  );
});

test("Kriterium 1: bei 500 Kunden traegt keine Abfrage des Speichervorgangs die Kennung eines anderen Kunden als des geaenderten (ausser der Nutzung des Betreiber-Mandanten, die jedes Speichern unveraendert schreibt)", async () => {
  const fremde = nurKundeA(await abfragenFuerEineNummer(GROSSER_BESTAND));

  assert.deepEqual(fremde.slice(0, 3), [], `keine Abfrage nennt einen anderen Kunden als ${KUNDE_A} (gefunden: ${fremde.length})`);
});


test("Kriterium 2: ein Speichervorgang schreibt nur Mandanten: Nummern und Nummern-Auftraege, die jemand in den geladenen Zustand legt, landen nicht in der Datenbank", async () => {
  const NEUER_KUNDE = "t_offen_neu";
  const FREMDE_NUMMER = "num_offen_kopie";
  const FREMDER_AUFTRAG = "job_offen_kopie";
  const { db, store, protokoll } = await bestand(ZWEI_KUNDEN);
  const zustand = store.load();
  zustand.tenants.push({ id: NEUER_KUNDE, status: "active" });
  zustand.numbers = [{ id: FREMDE_NUMMER, tenantId: KUNDE_B, e164: "+4930900999999", provider: "telnyx", status: "provisioning" }];
  zustand.provisioningJobs = [
    {
      id: FREMDER_AUFTRAG,
      tenantId: KUNDE_B,
      numberId: FREMDE_NUMMER,
      kind: "provision_number",
      idempotencyKey: FREMDER_AUFTRAG,
      createdAt: TRUNK_BELEG.nowIso,
      status: AUFTRAG_ALT,
      attempts: 0,
    },
  ];
  protokoll.length = 0;

  await speichern(store);

  assert.deepEqual(
    protokoll.filter(({ text }) => NUMMERN_SCHREIBEN.test(text)).map(({ text }) => text.trim().slice(0, 60)),
    [],
    "kein INSERT oder UPDATE auf number oder provisioning_job im Speichervorgang",
  );
  assert.equal((await lese(db, { tenantId: NEUER_KUNDE, sql: "SELECT id FROM tenant WHERE id = $1", werte: [NEUER_KUNDE] })).length, 1, "der neue Kunde steht in der Datenbank");
  assert.deepEqual(await lese(db, { tenantId: KUNDE_B, sql: "SELECT id FROM number WHERE id = $1", werte: [FREMDE_NUMMER] }), [], "die Nummer aus dem Zustand steht nicht in der Datenbank");
  assert.deepEqual(await lese(db, { tenantId: KUNDE_B, sql: "SELECT id FROM provisioning_job WHERE id = $1", werte: [FREMDER_AUFTRAG] }), [], "der Auftrag aus dem Zustand steht nicht in der Datenbank");
});

test("Kriterium 2: nach dem Speichern stehen neuer Kunde und direkt gebuchter Verbrauch in der Datenbank, und eine zweite Instanz liest sie", async () => {
  const NEUER_KUNDE = "t_offen_neu";
  const EINGABE_TOKENS = 1234;
  const { db, runner, store } = await bestand(ZWEI_KUNDEN);
  store.load().tenants.push({ id: NEUER_KUNDE, status: "active" });
  await store.trackUsage(KUNDE_A, tokensOf(EINGABE_TOKENS), PRICES);

  await speichern(store);

  assert.equal((await lese(db, { tenantId: NEUER_KUNDE, sql: "SELECT id FROM tenant WHERE id = $1", werte: [NEUER_KUNDE] })).length, 1, "der neue Kunde steht in der Datenbank");
  assert.equal(Number((await lese(db, { tenantId: KUNDE_A, sql: "SELECT input_tokens FROM usage WHERE tenant_id = $1", werte: [KUNDE_A] }))[0]?.input_tokens), EINGABE_TOKENS, "der Verbrauch von A steht in der Datenbank");

  const zweite = makePgStore(runner);
  await zweite.init();
  assert.ok(await zweite.ensureTenant(NEUER_KUNDE), "die zweite Instanz findet den neuen Kunden");
  assert.equal((await zweite.usageOf(KUNDE_A)).inputTokens, EINGABE_TOKENS, "die zweite Instanz liest den Verbrauch von A");
});
