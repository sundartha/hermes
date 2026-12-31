import { before, test } from "node:test";
import assert from "node:assert/strict";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { gemeinsamerStart } from "../gemeinsam/gemeinsamer-start.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { anrufAnBis, mitZweiHermesAufPostgres, neueAnrufe, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { warteBis } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HTTP_FORBIDDEN = 403;
const DEPLOY_TOKEN = "anrufpause-zwei-instanzen-token-0123456789";
const PAUSE_PFAD = "/intern/anrufpause";
const PAUSENTEXT = "frozen";
const TABELLE = "platform_anrufpause";
const TABELLE_VERSTECKT = "platform_anrufpause_versteckt";
const PLAETZE_SQL = "SELECT count(*)::int AS anzahl FROM leitungsplatz WHERE call_id = $1";
const MIT_TOKEN = Object.freeze({ HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN });

const pauseAnfrage = (instanz, { methode = "GET", koerper } = {}) =>
  abrufMitFrist(`${instanz.localUrl}${PAUSE_PFAD}`, {
    method: methode,
    headers: {
      Authorization: `Bearer ${DEPLOY_TOKEN}`,
      ...(koerper === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(koerper === undefined ? {} : { body: JSON.stringify(koerper) }),
  });

async function pauseSetzen(instanz, an) {
  const res = await pauseAnfrage(instanz, { methode: "POST", koerper: { an } });
  assert.equal(res.status, HTTP_OK);
  assert.deepEqual(await res.json(), { an });
}

async function pauseLesen(instanz) {
  const res = await pauseAnfrage(instanz);
  assert.equal(res.status, HTTP_OK);
  return res.json();
}

async function lehntAb(instanz, { rufeAn, anbieter }) {
  const starts = anbieter.starts().length;
  const res = await rufeAn(instanz);
  assert.equal(res.status, HTTP_FORBIDDEN);
  assert.equal((await res.json()).error, PAUSENTEXT);
  await instanz.hintergrund.abwarten();
  assert.equal(anbieter.starts().length, starts, "beim Anbieter startet kein Anruf");
}

async function plaetzeFrei(sql, callId) {
  const { rows } = await sql(PLAETZE_SQL, [callId]);
  return rows[0].anzahl === 0;
}

async function startetUndEndet(t, instanz, { rufeAn, ziel, anbieter, sql, aenderungen }) {
  const starts = anbieter.starts().length;
  const to = ziel();
  assert.equal((await rufeAn(instanz, { to })).status, HTTP_OK, "ohne Pause startet der Anruf");
  const anruf = await anrufAnBis(sql, { ziel: to, genug: ({ status, konversation }) => status === "active" && konversation, t, aenderungen });
  assert.equal(anbieter.starts().length, starts + 1, "beim Anbieter startet genau ein Anruf");
  await anbieter.legtAuf(anruf.konversation);
  await warteBis(t, { quellen: [aenderungen] }, () => plaetzeFrei(sql, anruf.id));
}

async function brichWartendeAbfrageAb(t, { sql, sperren }) {
  const { rows: halter } = await sql("SELECT pg_backend_pid() AS pid");
  const pid = await warteBis(t, { quellen: [sperren] }, async () => (await sperren.wartendeHinter(halter[0].pid))[0]);
  const { rows } = await sql("SELECT pg_cancel_backend($1) AS abgebrochen", [pid]);
  assert.deepEqual(rows, [{ abgebrochen: true }]);
}

let paar;
before(async (t) => {
  if (!postgresVorhanden()) return;
  paar = await gemeinsamerStart(t, (kontext, lauf) =>
    mitZweiHermesAufPostgres(kontext, { env: MIT_TOKEN }, (umgebung) => {
      const { anbieter, sql, aenderungen } = umgebung;
      return lauf({ ...umgebung, welt: { ...neueAnrufe(), anbieter, sql, aenderungen } });
    }),
  );
}, { timeout: ZEITGRENZE_MS });

async function waehrendDerPause(instanz, lauf) {
  await pauseSetzen(instanz, true);
  try {
    await lauf();
  } finally {
    await pauseSetzen(instanz, false);
  }
}

async function beiVersteckterPause(sql, lauf) {
  await sql(`ALTER TABLE ${TABELLE} RENAME TO ${TABELLE_VERSTECKT}`);
  try {
    await lauf();
  } finally {
    await sql(`ALTER TABLE ${TABELLE_VERSTECKT} RENAME TO ${TABELLE}`);
  }
}

test("Anrufpause: eine Pause, die Instanz A setzt, lehnt den naechsten Anruf ueber Instanz B ab, bis A sie aufhebt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!paar) return t.skip("kein Postgres");
  const { a, b, welt } = paar;
  await startetUndEndet(t, b, welt);
  await waehrendDerPause(a, () => lehntAb(b, welt));
  await startetUndEndet(t, b, welt);
});

test("Anrufpause: ist die Pause nicht lesbar, lehnt Hermes jeden Anruf ab, bis sie wieder lesbar ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!paar) return t.skip("kein Postgres");
  const { b, sql, welt } = paar;
  await beiVersteckterPause(sql, async () => {
    await lehntAb(b, welt);
    await lehntAb(b, welt);
    assert.deepEqual(await pauseLesen(b), { an: true }, "die Abfrage der Pause meldet sie als aktiv");
  });
  await startetUndEndet(t, b, welt);
});

test("Anrufpause: bricht Postgres das haengende Lesen der Pause ab, lehnt Hermes den Anruf ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!paar) return t.skip("kein Postgres");
  const { b, db, sql, welt } = paar;
  const sperren = await sperrAenderungen(t, db.adresse);
  await sql("BEGIN");
  try {
    await sql(`LOCK TABLE ${TABELLE} IN ACCESS EXCLUSIVE MODE`);
    await Promise.all([lehntAb(b, welt), brichWartendeAbfrageAb(t, { sql, sperren })]);
  } finally {
    await sql("ROLLBACK");
  }
  await startetUndEndet(t, b, welt);
});

test("Anrufpause: ein Neustart setzt die Pause nicht zurueck, auch die neue Instanz lehnt Anrufe ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!paar) return t.skip("kein Postgres");
  const { a, starte, welt } = paar;
  await waehrendDerPause(a, async () => {
    const neue = await starte();
    try {
      assert.deepEqual(await pauseLesen(neue), { an: true });
      await lehntAb(neue, welt);
    } finally {
      await neue.stop();
    }
  });
});
