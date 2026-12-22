import assert from "node:assert/strict";
import { test } from "node:test";

import { makeGracefulShutdown } from "../../src/abschalten.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const KLEINER_BESTAND = 10;
const GROSSER_BESTAND = 500;
const DREI_KUNDEN = 3;
const ZWEI_KUNDEN = 2;
const KUNDE_A = "t_offen_1";
const KUNDE_B = "t_offen_2";
const KUNDE_C = "t_offen_3";
const ALTER_STATUS = "active";
const NEUER_STATUS = "failed";
const AUFTRAG_VON_A = "job_offen_1";
const AUFTRAG_ALT = "queued";
const AUFTRAG_NEU = "done";
const TRUNK_BELEG = Object.freeze({ nowIso: "2026-12-22T10:00:00.000Z", zugangFp: "fp_offen_mandanten" });
const ABSCHALT_CONFIG = Object.freeze({ server: Object.freeze({ shutdownDrainTimeoutMs: 10_000 }) });
const SCHREIBFEHLER = "schreiben gestoert offene mandanten";

const MANDANTEN_ANLEGEN = `INSERT INTO tenant (id, status)
  SELECT 't_offen_' || g, 'active' FROM generate_series(1, $1::int) AS g`;
const NUMMERN_ANLEGEN = `INSERT INTO number (id, tenant_id, e164, provider, status)
  SELECT 'num_offen_' || g, 't_offen_' || g, '+4930900' || lpad(g::text, 5, '0'), 'telnyx', 'active'
  FROM generate_series(1, $1::int) AS g`;
const AUFTRAG_ANLEGEN = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at)
  VALUES ($1, $2, $3, 'provision_number', 'queued', $4, 0, now())`;
const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const SCHREIB_ABFRAGE = /^\s*(INSERT|UPDATE)\b/i;
const NUMMER_AENDERN = /^\s*UPDATE\s+number\b/i;

const nummerVon = (tenantId) => tenantId.replace("t_offen_", "num_offen_");

function macheStoerung() {
  let muster = null;
  return {
    einschleusen: (naechstes) => {
      muster = naechstes;
    },
    offen: () => muster !== null,
    trifft: (text) => {
      if (!muster?.test(text)) return false;
      muster = null;
      return true;
    },
  };
}

function protokollierenderLaeufer(runner, protokoll, stoerung) {
  return {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: (text, werte) => {
            protokoll.push({ text, werte: werte ?? [] });
            if (stoerung.trifft(text)) return Promise.reject(new Error(SCHREIBFEHLER));
            return client.query(text, werte);
          },
        }),
      ),
  };
}

async function bestand(anzahl, { auftragFuerA = false } = {}) {
  const { db, runner } = await makePgTestStore();
  await db.query(MANDANTEN_ANLEGEN, [anzahl]);
  await db.query(NUMMERN_ANLEGEN, [anzahl]);
  if (auftragFuerA) await db.query(AUFTRAG_ANLEGEN, [AUFTRAG_VON_A, KUNDE_A, nummerVon(KUNDE_A), AUFTRAG_VON_A]);
  const protokoll = [];
  const stoerung = macheStoerung();
  const store = makePgStore(protokollierenderLaeufer(runner, protokoll, stoerung));
  await store.init();
  return { db, runner, store, protokoll, stoerung };
}

async function lese(db, { tenantId, sql, werte }) {
  await db.query(MANDANT_SETZEN, [tenantId]);
  return (await db.query(sql, werte)).rows;
}

const nummernStatus = async (db, tenantId) =>
  (await lese(db, { tenantId, sql: "SELECT status FROM number WHERE id = $1", werte: [nummerVon(tenantId)] }))[0]?.status;

const auftragStatus = async (db) =>
  (await lese(db, { tenantId: KUNDE_A, sql: "SELECT status FROM provisioning_job WHERE id = $1", werte: [AUFTRAG_VON_A] }))[0]?.status;

const nummerIm = (store, tenantId) => store.load().numbers.find((nummer) => nummer.id === nummerVon(tenantId));

const mitKennung = (abfrage, tenantId) => abfrage.werte.some((wert) => wert === tenantId);

function erstesSpeichern(protokoll) {
  const anfang = protokoll.findIndex(({ text }) => /^\s*BEGIN\b/i.test(text));
  const ende = protokoll.findIndex(({ text }, stelle) => stelle > anfang && /^\s*COMMIT\b/i.test(text));
  return anfang < 0 || ende < 0 ? [] : protokoll.slice(anfang + 1, ende);
}

const schreibtFuer = (abfragen, tenantId) =>
  abfragen.filter((abfrage) => SCHREIB_ABFRAGE.test(abfrage.text) && mitKennung(abfrage, tenantId));

async function speichern(store) {
  await store.save();
  await store.drainFlushes();
}

async function ueberFassade(store) {
  const gesetzt = store.markNumberElInboundTrunkBelegt(nummerVon(KUNDE_A), TRUNK_BELEG);
  assert.equal(gesetzt.changed, true, "die Nummer von Kunde A bekommt den Trunk-Beleg");
  await gesetzt.geschrieben;
}

function imZustand(store) {
  nummerIm(store, KUNDE_A).status = NEUER_STATUS;
}

async function abfragenFuerEineNummer(anzahl, aendern = ueberFassade) {
  const { store, protokoll } = await bestand(anzahl);
  protokoll.length = 0;
  await aendern(store);
  await speichern(store);
  return { protokoll: [...protokoll], kunden: store.load().tenants.map(({ id }) => id) };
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

test("Kriterium 1: schreibt das Speichern selbst die offene Nummer eines Kunden, braucht es bei 10 und bei 500 Kunden gleich viele Abfragen", async () => {
  const klein = await abfragenFuerEineNummer(KLEINER_BESTAND, imZustand);
  const gross = await abfragenFuerEineNummer(GROSSER_BESTAND, imZustand);

  assert.equal(schreibtFuer(erstesSpeichern(klein.protokoll), KUNDE_A).length, 1, "bei 10 Kunden schreibt das Speichern die Nummer von A");
  assert.equal(schreibtFuer(erstesSpeichern(gross.protokoll), KUNDE_A).length, 1, "bei 500 Kunden schreibt das Speichern die Nummer von A");
  assert.equal(
    gross.protokoll.length,
    klein.protokoll.length,
    `die Zahl der Abfragen haengt nicht von der Zahl der Kunden ab (bei 10 Kunden ${klein.protokoll.length}, bei 500 Kunden ${gross.protokoll.length})`,
  );
});

test("Kriterium 1: schreibt das Speichern selbst die offene Nummer eines von 500 Kunden, traegt keine Abfrage die Kennung eines anderen Kunden (ausser der Nutzung des Betreiber-Mandanten)", async () => {
  const fremde = nurKundeA(await abfragenFuerEineNummer(GROSSER_BESTAND, imZustand));

  assert.deepEqual(fremde.slice(0, 3), [], `keine Abfrage nennt einen anderen Kunden als ${KUNDE_A} (gefunden: ${fremde.length})`);
});

test("Kriterium 2: nach dem Speichern stehen Nummern, Nummern-Auftraege, neuer Kunde, Verbrauch und Posteingang in der Datenbank und eine zweite Instanz liest sie", async () => {
  const NEUER_KUNDE = "t_offen_neu";
  const NEUE_NUMMER = "num_offen_neu";
  const NEUER_AUFTRAG = "job_offen_neu";
  const EINGABE_TOKENS = 1234;
  const MELDUNG_TITEL = "Hinweis offene Mandanten";
  const { db, runner, store } = await bestand(ZWEI_KUNDEN);
  const zustand = store.load();
  zustand.tenants.push({ id: NEUER_KUNDE, status: "active" });
  nummerIm(store, KUNDE_A).status = NEUER_STATUS;
  zustand.numbers.push({ id: NEUE_NUMMER, tenantId: KUNDE_B, e164: "+4930900999999", provider: "telnyx", status: "provisioning" });
  zustand.provisioningJobs.push({
    id: NEUER_AUFTRAG,
    tenantId: KUNDE_B,
    numberId: NEUE_NUMMER,
    kind: "provision_number",
    idempotencyKey: NEUER_AUFTRAG,
    createdAt: TRUNK_BELEG.nowIso,
    status: AUFTRAG_ALT,
    attempts: 0,
  });
  zustand.usage[KUNDE_A] = { ...store.usageOf(KUNDE_A), inputTokens: EINGABE_TOKENS };
  store.addNotification(MELDUNG_TITEL, "Meldung ohne Anruf");

  await speichern(store);

  assert.equal(await nummernStatus(db, KUNDE_A), NEUER_STATUS, "der geaenderte Status der Nummer von A steht in der Datenbank");
  assert.equal((await lese(db, { tenantId: KUNDE_B, sql: "SELECT status FROM number WHERE id = $1", werte: [NEUE_NUMMER] }))[0]?.status, "provisioning", "die neue Nummer von B steht in der Datenbank");
  assert.equal((await lese(db, { tenantId: KUNDE_B, sql: "SELECT status FROM provisioning_job WHERE id = $1", werte: [NEUER_AUFTRAG] }))[0]?.status, AUFTRAG_ALT, "der neue Auftrag von B steht in der Datenbank");
  assert.equal((await lese(db, { tenantId: NEUER_KUNDE, sql: "SELECT id FROM tenant WHERE id = $1", werte: [NEUER_KUNDE] })).length, 1, "der neue Kunde steht in der Datenbank");
  assert.equal(Number((await lese(db, { tenantId: KUNDE_A, sql: "SELECT input_tokens FROM usage WHERE tenant_id = $1", werte: [KUNDE_A] }))[0]?.input_tokens), EINGABE_TOKENS, "der Verbrauch von A steht in der Datenbank");
  assert.equal((await db.query("SELECT title FROM notification WHERE title = $1 AND call_id IS NULL", [MELDUNG_TITEL])).rows.length, 1, "die Meldung ohne Anruf steht in der Datenbank");

  const zweite = makePgStore(runner);
  await zweite.init();
  const gelesen = zweite.load();
  assert.equal(nummerIm(zweite, KUNDE_A)?.status, NEUER_STATUS, "die zweite Instanz liest den Status der Nummer von A");
  assert.equal(gelesen.numbers.find(({ id }) => id === NEUE_NUMMER)?.status, "provisioning", "die zweite Instanz liest die neue Nummer");
  assert.equal(gelesen.provisioningJobs.find(({ id }) => id === NEUER_AUFTRAG)?.status, AUFTRAG_ALT, "die zweite Instanz liest den neuen Auftrag");
  assert.ok(gelesen.tenants.some(({ id }) => id === NEUER_KUNDE), "die zweite Instanz kennt den neuen Kunden");
  assert.equal(zweite.usageOf(KUNDE_A).inputTokens, EINGABE_TOKENS, "die zweite Instanz liest den Verbrauch von A");
  assert.ok(gelesen.notifications.some(({ title }) => title === MELDUNG_TITEL), "die zweite Instanz liest die Meldung");
});

test("Kriterium 3: aendert ein Vorgang Nummern von A und B und einen Auftrag von A, schreibt ein einziges Speichern genau diese und laesst den unveraenderten Kunden C aus", async () => {
  const { db, store, protokoll } = await bestand(DREI_KUNDEN, { auftragFuerA: true });
  nummerIm(store, KUNDE_A).status = NEUER_STATUS;
  nummerIm(store, KUNDE_B).status = NEUER_STATUS;
  const auftrag = store.load().provisioningJobs.find(({ id }) => id === AUFTRAG_VON_A);
  auftrag.status = AUFTRAG_NEU;
  protokoll.length = 0;

  await speichern(store);

  assert.equal(await nummernStatus(db, KUNDE_A), NEUER_STATUS, "die Nummer von A ist geschrieben");
  assert.equal(await nummernStatus(db, KUNDE_B), NEUER_STATUS, "die Nummer von B ist geschrieben");
  assert.equal(await auftragStatus(db), AUFTRAG_NEU, "der Auftrag von A ist geschrieben");
  const imSpeichern = erstesSpeichern(protokoll);
  assert.equal(schreibtFuer(imSpeichern, KUNDE_A).length, 2, "Nummer und Auftrag von A werden zwischen BEGIN und COMMIT dieses Speicherns geschrieben");
  assert.equal(schreibtFuer(imSpeichern, KUNDE_B).length, 1, "die Nummer von B wird zwischen BEGIN und COMMIT dieses Speicherns geschrieben");
  assert.deepEqual(
    protokoll.filter((abfrage) => mitKennung(abfrage, KUNDE_C)).map(({ text }) => text.trim().slice(0, 60)),
    [],
    "keine Abfrage des Speicherns nennt den unveraenderten Kunden C",
  );
  assert.equal(await nummernStatus(db, KUNDE_C), ALTER_STATUS, "die Nummer von C bleibt unveraendert");
});

test("Kriterium 4: scheitert das Schreiben der Nummer von A, holt das naechste Speichern fuer Kunde B die Aenderung von A nach", async () => {
  const { db, store, protokoll, stoerung } = await bestand(ZWEI_KUNDEN);
  nummerIm(store, KUNDE_A).status = NEUER_STATUS;
  stoerung.einschleusen(NUMMER_AENDERN);

  await store.save();

  await assert.rejects(store.drainFlushes(), { message: SCHREIBFEHLER }, "das gescheiterte Speichern meldet seinen Fehler");
  assert.equal(stoerung.offen(), false, "der Fehler wurde beim Schreiben der Nummer eingeschleust");
  assert.equal(await nummernStatus(db, KUNDE_A), ALTER_STATUS, "nach dem gescheiterten Speichern steht der alte Status von A in der Datenbank");
  const nachDemFehler = protokoll.length;
  nummerIm(store, KUNDE_B).status = NEUER_STATUS;
  assert.deepEqual(schreibtFuer(protokoll.slice(nachDemFehler), KUNDE_A), [], "zwischen den Speichervorgaengen schreibt kein anderer Weg die Nummer von A");

  await speichern(store);

  const imZweiten = erstesSpeichern(protokoll.slice(nachDemFehler));
  assert.equal(schreibtFuer(imZweiten, KUNDE_A).length, 1, "das Speichern fuer B schreibt die liegengebliebene Aenderung von A zwischen seinem BEGIN und COMMIT");
  assert.equal(schreibtFuer(imZweiten, KUNDE_B).length, 1, "das Speichern fuer B schreibt die Nummer von B");
  assert.equal(await nummernStatus(db, KUNDE_A), NEUER_STATUS, "die Aenderung von A steht nach dem zweiten Speichern in der Datenbank");
  assert.equal(await nummernStatus(db, KUNDE_B), NEUER_STATUS, "die Aenderung von B steht nach dem zweiten Speichern in der Datenbank");
});

test("Kriterium 5: beim Abschalten werden ungeschriebene Aenderungen an Nummern zweier Kunden geschrieben", async () => {
  const { db, store } = await bestand(ZWEI_KUNDEN);
  nummerIm(store, KUNDE_A).status = NEUER_STATUS;
  nummerIm(store, KUNDE_B).status = NEUER_STATUS;
  assert.equal(await nummernStatus(db, KUNDE_A), ALTER_STATUS, "vor dem Abschalten ist die Aenderung von A ungeschrieben");
  assert.equal(await nummernStatus(db, KUNDE_B), ALTER_STATUS, "vor dem Abschalten ist die Aenderung von B ungeschrieben");
  const beendet = [];
  const abschalten = makeGracefulShutdown({
    httpServer: { close: (fertig) => fertig(), closeIdleConnections: () => {} },
    store,
    config: ABSCHALT_CONFIG,
    exit: (code) => beendet.push(code),
    log: () => {},
    logError: () => {},
  });

  await abschalten("SIGTERM");

  assert.deepEqual(beendet, [0], "das Abschalten endet ohne Fehler");
  assert.equal(await nummernStatus(db, KUNDE_A), NEUER_STATUS, "nach dem Abschalten steht die Aenderung von A in der Datenbank");
  assert.equal(await nummernStatus(db, KUNDE_B), NEUER_STATUS, "nach dem Abschalten steht die Aenderung von B in der Datenbank");
});

