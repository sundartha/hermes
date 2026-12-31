import { test } from "node:test";
import assert from "node:assert/strict";
import { zustandInPgBoss } from "../gemeinsam/auftrag-ausgang.js";
import { neueUhr, pgBossUmgebung, wackeligeWarteschlange } from "../gemeinsam/pgboss-umgebung.js";

const KIND = "provision_number";
const FEHLVERSUCHE = 4;
const MINUTE_MS = 60_000;
const STUNDE_MS = 60 * MINUTE_MS;
const ABLAUF_MS = 30 * MINUTE_MS;

const auftrag = (nummer) => ({
  kind: KIND,
  payload: { numberId: nummer },
  idempotencyKey: `provision_${nummer}`,
});

async function mitAbsturz(t, nummer) {
  const clock = neueUhr();
  const umgebung = await pgBossUmgebung(t, { clock });
  const id = await umgebung.queue.enqueue(auftrag(nummer));
  return { ...umgebung, clock, id };
}

test("K1-1: pg-boss stellt einen Auftrag zu, drain führt ihn aus, danach ist er done", async (t) => {
  const umgebung = await pgBossUmgebung(t);
  const { db, queue } = umgebung;
  const id = await queue.enqueue(auftrag("num_1"));
  assert.equal(await zustandInPgBoss(db, id), "queued");
  const gesehen = [];
  assert.equal(await queue.drain(async (job) => gesehen.push(job)), 1);
  const [job] = gesehen;
  assert.deepEqual(
    [job.kind, job.payload, job.idempotencyKey],
    [KIND, { numberId: "num_1" }, "provision_num_1"],
  );
  assert.equal(await zustandInPgBoss(db, id), "done");
});

test("K1-5: nach Absturz mitten im Auftrag wird er nach Ablauf erneut zugestellt", async (t) => {
  const umgebung = await mitAbsturz(t, "num_5");
  const { db, queue, clock, id } = umgebung;
  await db.abfragen(
    "UPDATE pgboss.job SET state = 'active', started_on = to_timestamp($1 / 1000.0) WHERE name = $2",
    [clock.now(), KIND],
  );
  assert.equal(
    await queue.drain(async () => assert.fail("Auftrag darf noch nicht fällig sein")),
    0,
  );
  await clock.tick(ABLAUF_MS);
  const gesehen = [];
  assert.equal(await queue.drain(async (job) => gesehen.push(job.idempotencyKey)), 1);
  assert.deepEqual(gesehen, ["provision_num_5"]);
  assert.equal(await zustandInPgBoss(db, id), "done");
});

test("K1-6: nach dem vierten Fehlversuch landet der Auftrag in der Totpost-Ablage und kommt nicht wieder", async (t) => {
  const umgebung = await mitAbsturz(t, "num_6");
  const { db, queue, clock, id } = umgebung;
  let versuche = 0;
  const scheitern = async () => {
    versuche += 1;
    throw new Error("Anbieter nicht erreichbar");
  };
  for (let runde = 1; runde <= FEHLVERSUCHE; runde += 1) {
    assert.equal(await queue.drain(scheitern), 1, `Versuch ${runde} wird zugestellt`);
    await clock.tick(ABLAUF_MS);
  }
  assert.equal(versuche, FEHLVERSUCHE);
  assert.equal(await queue.drain(scheitern), 0);
  assert.equal(await zustandInPgBoss(db, id), "failed");
  const { rows } = await db.abfragen("SELECT data FROM pgboss.job WHERE name = $1", [
    `${KIND}_totpost`,
  ]);
  assert.deepEqual(
    rows.map((zeile) => zeile.data.idempotencyKey),
    ["provision_num_6"],
  );
});

test("K1-9: ein neuer Prozess findet die Aufträge des alten, auch ohne eigenes enqueue", async (t) => {
  const umgebung = await pgBossUmgebung(t);
  await umgebung.queue.enqueue(auftrag("num_9"));
  await umgebung.queue.stop();
  const gesehen = [];
  const verarbeitet = await umgebung
    .weitereQueue()
    .drain(async (job) => gesehen.push(job.idempotencyKey));
  assert.equal(verarbeitet, 1);
  assert.deepEqual(gesehen, ["provision_num_9"]);
});

const ausgabenNachSchluessel = async (db) => {
  const { rows } = await db.abfragen(
    "SELECT singleton_key, output FROM pgboss.job WHERE name = $1 ORDER BY singleton_key",
    [KIND],
  );
  return Object.fromEntries(rows.map((zeile) => [zeile.singleton_key, zeile.output]));
};

test("K1-12: faellt die Datenbankverbindung der Warteschlange kurz aus, nimmt sie danach weiter Auftraege an und fuehrt sie aus", async (t) => {
  const { queue } = await pgBossUmgebung(t, { logger: { error() {} } });
  const instanz = await queue.start();

  instanz.emit("error", new Error("Verbindung verloren"));

  await queue.enqueue(auftrag("num_12"));
  assert.equal(await queue.drain(async () => undefined), 1);
});

test("K1-13: ein scheiternder Handler hinterlässt seine Fehlermeldung am Auftrag, auch bei Nicht-Error-Werten", async (t) => {
  const umgebung = await pgBossUmgebung(t);
  const { queue } = umgebung;
  const ursachen = {
    provision_a: new Error("Anbieter nicht erreichbar"),
    provision_b: "Textfehler",
    provision_c: null,
  };
  for (const nummer of ["a", "b", "c"]) await queue.enqueue(auftrag(nummer));
  const scheitern = async (job) => {
    throw ursachen[job.idempotencyKey];
  };
  assert.equal(await queue.drain(scheitern), 3);
  assert.deepEqual(await ausgabenNachSchluessel(umgebung.db), {
    provision_a: { message: "Anbieter nicht erreichbar" },
    provision_b: { message: "Textfehler" },
    provision_c: { message: "null" },
  });
});

test("K1-15: enqueue ohne Textschlüssel wird abgewiesen, nennt den idempotencyKey und reiht nichts ein", async (t) => {
  const umgebung = await pgBossUmgebung(t);
  for (const schluessel of ["", undefined, null, 42])
    await assert.rejects(
      umgebung.queue.enqueue({ kind: KIND, payload: {}, idempotencyKey: schluessel }),
      { name: "TypeError", message: /idempotencyKey/ },
    );
  const gueltig = await umgebung.queue.enqueue(auftrag("num_15"));
  const verarbeitet = [];
  await umgebung.queue.drain(async (job) => verarbeitet.push(job.id));
  assert.deepEqual(verarbeitet, [gueltig]);
});

test("K1-16: ein wiederholtes enqueue liefert die Kennung des Auftrags mit demselben Schlüssel, nicht irgendeines anderen", async (t) => {
  const umgebung = await pgBossUmgebung(t);
  const { queue } = umgebung;
  const erster = await queue.enqueue(auftrag("num_16a"));
  const zweiter = await queue.enqueue(auftrag("num_16b"));
  assert.notEqual(erster, zweiter);
  assert.equal(await queue.enqueue(auftrag("num_16a")), erster);
  assert.equal(await queue.enqueue(auftrag("num_16b")), zweiter);
});

test("K1-17: scheitert der Start an der Datenbank, wird er beim nächsten Gebrauch neu versucht und stop wirft nicht", async (t) => {
  const { queue, zustand } = await wackeligeWarteschlange(t);
  await assert.rejects(queue.start(), /Datenbank nicht erreichbar/);
  await queue.stop();
  await assert.rejects(queue.enqueue(auftrag("num_17")), /Datenbank nicht erreichbar/);
  zustand.ausfall = false;
  assert.equal(typeof (await queue.enqueue(auftrag("num_17"))), "string");
  assert.equal(await queue.drain(async () => undefined), 1);
});

test("K1-17b: stop während ein Start scheitert, wirft nicht und lässt einen neuen Start zu", async (t) => {
  const { queue, zustand } = await wackeligeWarteschlange(t);
  const start = queue.start();
  const stopp = queue.stop();
  await assert.rejects(start, /Datenbank nicht erreichbar/);
  await stopp;
  zustand.ausfall = false;
  assert.equal(typeof (await queue.enqueue(auftrag("num_17b"))), "string");
});

const ANLEGEN_SPERREN = `
  CREATE FUNCTION pgboss.anlegen_sperren() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Anlegen gesperrt'; END $$;
  CREATE TRIGGER anlegen_sperren BEFORE INSERT ON pgboss.queue FOR EACH ROW EXECUTE FUNCTION pgboss.anlegen_sperren();
`;

test("K1-18: laesst sich die Warteschlange beim ersten Auftrag nicht anlegen, gelingt der naechste Versuch, sobald die Datenbank es erlaubt", async (t) => {
  const { db, queue } = await pgBossUmgebung(t);
  await queue.start();
  await db.abfragen(ANLEGEN_SPERREN);
  await assert.rejects(queue.enqueue(auftrag("num_18")), /Anlegen gesperrt/);
  await db.abfragen("DROP TRIGGER anlegen_sperren ON pgboss.queue");

  await queue.enqueue(auftrag("num_18"));

  assert.equal(await queue.drain(async () => undefined), 1);
});

test("K1-19: stop kehrt erst zurueck, wenn ein laufender Zeitplan-Lauf seine letzten Zeilen geschrieben hat", async (t) => {
  const clock = neueUhr();
  const { db, queue } = await pgBossUmgebung(t, { clock });
  await db.abfragen("CREATE TABLE geschrieben (zeile int)");
  const { promise: laeuft, resolve: begonnen } = Promise.withResolvers();
  const { promise: stoppVerlangt, resolve: weiterschreiben } = Promise.withResolvers();
  await queue.plane("stopp", STUNDE_MS, async () => {
    begonnen();
    await stoppVerlangt;
    for (let zeile = 1; zeile <= 20; zeile += 1) await db.abfragen("INSERT INTO geschrieben VALUES ($1)", [zeile]);
  });
  await clock.setTime(clock.now() + STUNDE_MS - MINUTE_MS);
  await clock.tick(2 * MINUTE_MS);
  await laeuft;

  const stopp = queue.stop();
  weiterschreiben();
  await stopp;

  const { rows } = await db.abfragen("SELECT count(*)::int AS zeilen FROM geschrieben");
  assert.deepEqual(rows, [{ zeilen: 20 }]);
});

test("K1-20: drain holt die Aufträge in Gruppen zu höchstens 5, nicht alle auf einmal", async (t) => {
  const umgebung = await pgBossUmgebung(t);
  const { queue, db } = umgebung;
  for (let nummer = 1; nummer <= 7; nummer += 1) await queue.enqueue(auftrag(`num_20_${nummer}`));
  const gleichzeitigAktiv = [];
  const zaehlen = async () => {
    const { rows } = await db.abfragen("SELECT count(*)::int AS n FROM pgboss.job WHERE state = 'active'");
    gleichzeitigAktiv.push(rows[0].n);
  };
  assert.equal(await queue.drain(zaehlen), 7);
  assert.deepEqual(gleichzeitigAktiv, [5, 4, 3, 2, 1, 2, 1]);
});

test("K1-21: nach einem erledigten Auftrag legt enqueue mit demselben Schlüssel einen neuen Auftrag an und liefert dessen Kennung, nicht die des alten", async (t) => {
  const umgebung = await pgBossUmgebung(t);
  const { db, queue } = umgebung;
  const erste = await queue.enqueue(auftrag("num_21"));
  assert.equal(await queue.drain(async () => undefined), 1);
  const zweite = await queue.enqueue(auftrag("num_21"));
  assert.notEqual(zweite, erste);
  assert.equal(await zustandInPgBoss(db, zweite), "queued");
  assert.equal(await zustandInPgBoss(db, erste), "done");
});

const AUFTRAG_ZURUECK = "auftrag-zurueck";
const ANRUFSTART = "anrufstart";
const anrufstart = (callId) => ({ kind: ANRUFSTART, payload: { callId }, idempotencyKey: callId });

const schluesselInDerAblage = async (db) => {
  const { rows } = await db.abfragen("SELECT data FROM pgboss.job WHERE name = $1", [`${ANRUFSTART}_totpost`]);
  return rows.map((zeile) => zeile.data.idempotencyKey);
};

function serverDerBeimErstenAuftragAbschaltet(queue) {
  const abschalten = new AbortController();
  const gesehen = [];
  const handler = async (job) => {
    gesehen.push(job.idempotencyKey);
    if (gesehen.length > 1) return undefined;
    await queue.enqueue(anrufstart("call_spaeter"));
    abschalten.abort();
    return AUFTRAG_ZURUECK;
  };
  return { gesehen, abruf: () => queue.drain(handler, ANRUFSTART, { abbruch: abschalten.signal }) };
}

const holeAlle = async (queue) => {
  const gesehen = [];
  await queue.drain(async (job) => gesehen.push(job.idempotencyKey), ANRUFSTART, { gleichzeitig: true });
  return gesehen;
};

test("Ein zurückgegebener Auftrag geht an genau einen anderen Server und liegt nicht in der Ablage für gescheiterte Aufträge", async (t) => {
  const { db, queue, weitereQueue } = await pgBossUmgebung(t);
  const id = await queue.enqueue(anrufstart("call_zurueck"));
  await serverDerBeimErstenAuftragAbschaltet(queue).abruf();
  assert.equal(await zustandInPgBoss(db, id), "queued");
  const jeServer = await Promise.all([holeAlle(weitereQueue()), holeAlle(weitereQueue())]);
  assert.deepEqual(jeServer.flat().sort(), ["call_spaeter", "call_zurueck"]);
  assert.equal(await zustandInPgBoss(db, id), "done");
  assert.deepEqual(await schluesselInDerAblage(db), []);
});

test("Ein Server, der beim Abschalten einen Auftrag zurückgibt, holt weder diesen noch einen neuen Auftrag", async (t) => {
  const { queue } = await pgBossUmgebung(t);
  await queue.enqueue(anrufstart("call_nicht_nochmal"));
  const server = serverDerBeimErstenAuftragAbschaltet(queue);
  await server.abruf();
  assert.deepEqual(server.gesehen, ["call_nicht_nochmal"]);
});

test("Geht bei der Rückgabe nur die Antwort der Datenbank verloren, holt ein anderer Server den Auftrag trotzdem, und er gilt nicht als gescheitert", async (t) => {
  const { db, queue, weitereQueue } = await pgBossUmgebung(t);
  await queue.enqueue(anrufstart("call_antwort_weg"));
  const instanz = await queue.start();
  const resume = instanz.resume.bind(instanz);
  instanz.resume = async (...angaben) => {
    await resume(...angaben);
    throw new Error("Verbindung verloren");
  };
  await Promise.allSettled([serverDerBeimErstenAuftragAbschaltet(queue).abruf()]);
  assert.deepEqual((await holeAlle(weitereQueue())).sort(), ["call_antwort_weg", "call_spaeter"]);
  assert.deepEqual(await schluesselInDerAblage(db), []);
});
