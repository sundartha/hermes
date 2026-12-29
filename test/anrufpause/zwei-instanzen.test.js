import { test } from "node:test";
import assert from "node:assert/strict";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { anrufAnBis, mitZweiHermesAufPostgres, neueAnrufe, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { warteBis } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HTTP_FORBIDDEN = 403;
const DEPLOY_TOKEN = "anrufpause-zwei-instanzen-token-0123456789";
const PAUSE_PFAD = "/intern/anrufpause";
const PAUSENTEXT = "frozen";
const PAUSEN_AUDIT = /place_call_denied.*grund=frozen quelle=anrufpause/;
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

const verstecken = (sql) => sql(`ALTER TABLE ${TABELLE} RENAME TO ${TABELLE_VERSTECKT}`);
const wiederherstellen = (sql) => sql(`ALTER TABLE ${TABELLE_VERSTECKT} RENAME TO ${TABELLE}`);

const bisAusgabe = (t, { instanz, seit }, muster) =>
  warteBis(t, { quellen: [instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout }, () =>
    muster.test(instanz.stdout.slice(seit)),
  );

async function lehntAb(t, instanz, { rufeAn, anbieter }) {
  const starts = anbieter.starts().length;
  const seit = instanz.stdout.length;
  const res = await rufeAn(instanz);
  assert.equal(res.status, HTTP_FORBIDDEN);
  assert.equal((await res.json()).error, PAUSENTEXT);
  await bisAusgabe(t, { instanz, seit }, PAUSEN_AUDIT);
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

test("Anrufpause mit zwei Instanzen auf einer Datenbank", { timeout: ZEITGRENZE_MS }, async (eltern) => {
  if (!postgresVorhanden()) return eltern.skip("kein Postgres");
  await mitZweiHermesAufPostgres(eltern, { env: MIT_TOKEN }, async ({ a, b, starte, anbieter, db, sql, aenderungen }) => {
    const welt = { ...neueAnrufe(), anbieter, sql, aenderungen };

    await eltern.test("eine Pause, die A setzt, lehnt den naechsten Anruf ueber B ab, bis A sie aufhebt", async (t) => {
      t.after(() => pauseSetzen(a, false));
      await startetUndEndet(t, b, welt);
      await pauseSetzen(a, true);
      await lehntAb(t, b, welt);
      await pauseSetzen(a, false);
      await startetUndEndet(t, b, welt);
    });

    await eltern.test("ist die Pause nicht lesbar, lehnt B jeden Anruf ab, bis sie wieder lesbar ist", async (t) => {
      const seit = b.stdout.length;
      await verstecken(sql);
      try {
        await lehntAb(t, b, welt);
        await lehntAb(t, b, welt);
        assert.deepEqual(await pauseLesen(b), { an: true }, "die Abfrage der Pause meldet sie als aktiv");
        await bisAusgabe(t, { instanz: b, seit }, /\[anrufpause\] nicht lesbar, gilt als aktiv/);
      } finally {
        await wiederherstellen(sql);
      }
      await startetUndEndet(t, b, welt);
    });

    await eltern.test("bricht Postgres das haengende Lesen der Pause ab, lehnt B den Anruf ab", async (t) => {
      const sperren = await sperrAenderungen(t, db.adresse);
      await sql("BEGIN");
      try {
        await sql(`LOCK TABLE ${TABELLE} IN ACCESS EXCLUSIVE MODE`);
        await Promise.all([lehntAb(t, b, welt), brichWartendeAbfrageAb(t, { sql, sperren })]);
      } finally {
        await sql("ROLLBACK");
      }
      await startetUndEndet(t, b, welt);
    });

    await eltern.test("ein Neustart von B setzt die Pause nicht zurueck, auch die neue Instanz lehnt ab", async (t) => {
      await pauseSetzen(a, true);
      await b.stop();
      const neueB = await starte();
      assert.deepEqual(await pauseLesen(a), { an: true });
      assert.deepEqual(await pauseLesen(neueB), { an: true });
      await lehntAb(t, neueB, welt);
    });
  });
});
