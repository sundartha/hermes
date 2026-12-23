import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const K = BOOTSTRAP_TENANT_ID;
const ANRUF = "call_posteingang_sql";
const KONTEXT_MIT_TRANSAKTION = /set_config\(\s*'app\.current_tenant'\s*,\s*\$\d+\s*,\s*true\s*\)/i;
const KONTEXT_FUER_DIE_SITZUNG = /set_config\(\s*'app\.current_tenant'[^)]*false\s*\)/i;
const ANRUFTABELLE = /(FROM|UPDATE)\s+call\b/i;
const BEGINN = /^\s*BEGIN\b/i;
const ENDE = /^\s*(COMMIT|ROLLBACK)\b/i;
const NUR_LESEN_ODER_MARKIEREN = /^\s*(BEGIN|COMMIT|ROLLBACK|SELECT\s+set_config|SET\s+LOCAL)\b|(FROM|UPDATE)\s+(call|action_item|notification)\b|WITH\s+wahl\b/i;
const TERMIN = { tenantId: K, title: "T-ohne-Reihe", startIso: "2030-04-01T10:00:00.000Z", endIso: "2030-04-01T11:00:00.000Z" };
const WARTEZEIT_MS = 2000;
const EINGANG_AM = "2026-12-01T10:00:00.000Z";

function protokollierenderLaeufer(db, protokoll, { anrufAnlegenHaelt = null } = {}) {
  return {
    withClient: (arbeit) =>
      arbeit({
        query: async (text, werte) => {
          protokoll.push(text);
          if (anrufAnlegenHaelt && /INSERT\s+INTO\s+call\b/i.test(text)) await anrufAnlegenHaelt;
          return db.query(text, werte);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
}

async function instanzMitProtokoll(optionen) {
  const { db } = await makePgTestStore();
  const protokoll = [];
  const b = makePgStore(protokollierenderLaeufer(db, protokoll, optionen));
  await b.init();
  return { b, db, protokoll };
}

async function anrufImPosteingangSaeen(db) {
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, max_duration_s, provider, inbox_entry_at)
     VALUES ($1, $2, 'tok_posteingang', 'inbound', 'completed', '+4915112345678', '+4930555000201', 'Ziel', $3, 600, 'telnyx', $3)`,
    [ANRUF, K, EINGANG_AM],
  );
}

async function kontextZuruecksetzen(db) {
  await db.query(`SELECT set_config('app.current_tenant', '', false)`);
}

async function kontextDanach(db) {
  const { rows } = await db.query(`SELECT current_setting('app.current_tenant', true) AS wert`);
  return rows[0].wert;
}

async function markeVon(db, callId) {
  const { rows } = await db.query(`SELECT inbox_seen_at FROM call WHERE id = $1`, [callId]);
  return rows[0].inbox_seen_at;
}

function transaktionUm(protokoll, stelle) {
  let beginn = -1;
  for (let i = stelle; i >= 0; i -= 1) {
    if (ENDE.test(protokoll[i])) break;
    if (BEGINN.test(protokoll[i])) {
      beginn = i;
      break;
    }
  }
  const ende = protokoll.findIndex((text, i) => i > stelle && ENDE.test(text));
  return { beginn, ende, abschnitt: beginn >= 0 && ende > beginn ? protokoll.slice(beginn, ende + 1) : [] };
}

function kontextNurInDerTransaktion(protokoll, betrifft) {
  const stellen = protokoll.map((text, i) => (betrifft.test(text) ? i : -1)).filter((i) => i >= 0);
  assert.ok(stellen.length > 0, `keine Abfrage auf ${betrifft} im Protokoll:\n${protokoll.join("\n")}`);
  for (const stelle of stellen) {
    const { beginn, ende, abschnitt } = transaktionUm(protokoll, stelle);
    assert.ok(beginn >= 0 && ende > stelle, `die Abfrage laeuft nicht zwischen BEGIN und COMMIT:\n${protokoll[stelle]}`);
    assert.ok(abschnitt.some((text) => KONTEXT_MIT_TRANSAKTION.test(text)), `in der Transaktion fehlt set_config(…, true):\n${abschnitt.join("\n")}`);
    assert.ok(!abschnitt.some((text) => KONTEXT_FUER_DIE_SITZUNG.test(text)), `in der Transaktion steht set_config(…, false):\n${abschnitt.join("\n")}`);
  }
}

function mitFrist(versprechen, was) {
  const signal = AbortSignal.timeout(WARTEZEIT_MS);
  const frist = new Promise((_, ablehnen) => {
    signal.addEventListener("abort", () => ablehnen(new Error(`${was} wartet auf ein haengendes Schreiben der Schreibreihe`)), { once: true });
  });
  return Promise.race([versprechen, frist]);
}

test("Der Posteingangs-Abruf laesst keinen Kundenkontext auf der Verbindung zurueck und liest und markiert nur in einer Transaktion", async () => {
  const { b, db, protokoll } = await instanzMitProtokoll();
  await anrufImPosteingangSaeen(db);
  await kontextZuruecksetzen(db);
  protokoll.length = 0;
  const seite = await b.takeInboxEntries(K, { limit: 5, includeSeen: false });
  assert.deepEqual(seite.entries.map((eintrag) => eintrag.call_id), [ANRUF]);
  assert.equal(seite.marked, 1);
  assert.ok(!(await kontextDanach(db)), "app.current_tenant gilt nach dem Abruf des Posteingangs noch auf der Verbindung");
  kontextNurInDerTransaktion(protokoll, ANRUFTABELLE);
});

test("Auch der Abruf mit includeSeen laesst keinen Kundenkontext auf der Verbindung zurueck", async () => {
  const { b, db, protokoll } = await instanzMitProtokoll();
  await anrufImPosteingangSaeen(db);
  await kontextZuruecksetzen(db);
  protokoll.length = 0;
  const seite = await b.takeInboxEntries(K, { limit: 5, includeSeen: true });
  assert.deepEqual(seite.entries.map((eintrag) => eintrag.call_id), [ANRUF]);
  assert.ok(!(await kontextDanach(db)), "app.current_tenant gilt nach dem Abruf mit includeSeen noch auf der Verbindung");
  kontextNurInDerTransaktion(protokoll, ANRUFTABELLE);
});

test("Nach dem Abruf schreibt der Speicher nichts weiter in die Datenbank, nur Lesen und Markieren laufen", async () => {
  const { b, db, protokoll } = await instanzMitProtokoll();
  await anrufImPosteingangSaeen(db);
  protokoll.length = 0;
  const seite = await b.takeInboxEntries(K, { limit: 5, includeSeen: false });
  assert.equal(seite.marked, 1);
  await b.drainFlushes();
  const fremd = protokoll.filter((text) => !NUR_LESEN_ODER_MARKIEREN.test(text));
  assert.deepEqual(fremd, [], `der Abruf hat weitere Anweisungen ausgeloest:\n${fremd.join("\n")}`);
});

test("Haengt ein Schreiben in der Schreibreihe, liest und schreibt der Kalender trotzdem sofort", async () => {
  let freigeben;
  const anrufAnlegenHaelt = new Promise((weiter) => {
    freigeben = weiter;
  });
  const { b } = await instanzMitProtokoll({ anrufAnlegenHaelt });
  const call = b.createCall({ direction: "outbound", from: "+49", to: "+4915112345678", tenantId: K });
  const haengend = b.persistCall(call.id).catch(() => {});
  try {
    const angelegt = await mitFrist(b.addCalendarEvent(TERMIN), "addCalendarEvent");
    const termine = await mitFrist(b.getCalendar(K), "getCalendar");
    assert.ok(termine.some((termin) => termin.id === angelegt.id));
    const konflikt = await mitFrist(b.findConflict(K, "2030-04-01T10:30:00.000Z", "2030-04-01T10:45:00.000Z"), "findConflict");
    assert.equal(konflikt?.id, angelegt.id);
  } finally {
    freigeben();
    await haengend;
  }
});

test("Der Speicher fuehrt keine Kopie des Kalenders: load() hat keinen Schluessel calendar, der Mandantenkontext kein Feld calendar", async () => {
  const { b } = await instanzMitProtokoll();
  await b.addCalendarEvent(TERMIN);
  assert.equal(b.load().calendar, undefined);
  assert.equal(Object.hasOwn(await b.tenantContext(K), "calendar"), false);
});

test("Holt A einen neuen Eintrag ab, liefert B ihn nicht mehr als neu, mit includeSeen weiterhin, und die Marke steht in der Datenbank", async () => {
  const { store: a, db } = await makePgTestStore();
  const b = makePgStore(protokollierenderLaeufer(db, []));
  await b.init();
  await anrufImPosteingangSaeen(db);
  const vonA = await a.takeInboxEntries(K, { limit: 5, includeSeen: false });
  assert.deepEqual(vonA.entries.map((eintrag) => eintrag.call_id), [ANRUF]);
  const vonB = await b.takeInboxEntries(K, { limit: 5, includeSeen: false });
  assert.deepEqual(vonB.entries, []);
  assert.equal(vonB.marked, 0);
  const mitGesehenen = await b.takeInboxEntries(K, { limit: 5, includeSeen: true });
  assert.deepEqual(mitGesehenen.entries.map((eintrag) => eintrag.call_id), [ANRUF]);
  assert.match(String(await markeVon(db, ANRUF)), /^\d{4}-\d\d-\d\dT/);
});
