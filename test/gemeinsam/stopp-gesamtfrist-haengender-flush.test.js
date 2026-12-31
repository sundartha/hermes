import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import { uhrDesKindes } from "./kind-fragen.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import { gemeinsameUmgebung } from "./zwei-prozesse.js";

const GESAMTFRIST_MS = 2000;
const ZEITGRENZE_MS = 60_000;
const GESAMTFRIST_ZEILE = "[shutdown] Gesamtfrist abgelaufen - Exit 1";
const TEILFRIST_MS = 1600;
const SIGNAL_ZEILE = "[shutdown] Signal SIGTERM";
const ANRUFER = "+4915112340000";
const NUMMER_SQL = "SELECT e164 FROM number WHERE tenant_id = $1";
const CALL_TABELLE_SQL = "SELECT 'call'::regclass::oid::int AS relation";
const ANRUFE_SQL = "SELECT 1 FROM call WHERE direction = 'inbound' AND from_e164 = $1";

async function starteMitHaengendemAnlegen(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  const prozess = await starteHermesAufEchtemPostgres(
    db.adresse,
    gemeinsameUmgebung(db.adresse, { SHUTDOWN_DRAIN_TIMEOUT_MS: String(GESAMTFRIST_MS) }),
  );
  t.after(() => prozess.stop());
  const sperren = await sperrAenderungen(t, db.adresse);
  const sperre = await db.verbinden();
  const [{ e164 }] = (await sperre.query(NUMMER_SQL, [BOOTSTRAP_TENANT_ID])).rows;
  const [{ relation }] = (await sperre.query(CALL_TABELLE_SQL)).rows;
  await sperre.query("BEGIN");
  await sperre.query("LOCK TABLE call IN EXCLUSIVE MODE");
  t.after(() => sperre.query("ROLLBACK").catch(() => {}));
  const anfrage = abrufMitFrist(`${prozess.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: "CAstopp", From: ANRUFER, To: e164 }),
  }).then(
    () => "beantwortet",
    () => "abgebrochen",
  );
  await warteBis(t, { quellen: [sperren], kind: prozess.child, ausgabe: () => prozess.stdout }, async () =>
    (await sperren.lesen()).sperren.some((wartende) => Number(wartende.relation) === relation),
  );
  return { prozess, sperre, anfrage };
}

async function stoppeBeiStehenderUhr(t, prozess) {
  const { child, ereignisse } = prozess;
  const uhr = uhrDesKindes(child, { auchMittenImZugriff: true });
  await uhr.anhalten();
  const beendet = once(child, "exit").then(([code]) => code);
  child.kill("SIGTERM");
  await warteBis(t, { quellen: [ereignisse], kind: child, ausgabe: () => prozess.stdout }, () => prozess.stdout.includes(SIGNAL_ZEILE));
  return { uhr, beendet };
}

test(
  "S4: haengt beim Stopp das Anlegen eines Anrufs, laeuft der Prozess bis zur Gesamtfrist und endet dann mit Exit 1 und der Zeile, an der die Lastprobe den unsauberen Neustart erkennt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const aufbau = await starteMitHaengendemAnlegen(t);
    if (!aufbau) return;
    const { prozess } = aufbau;
    const { uhr, beendet } = await stoppeBeiStehenderUhr(t, prozess);

    await uhr.vorstellen(GESAMTFRIST_MS - 1);
    assert.equal(prozess.child.exitCode, null, "1 ms vor der Gesamtfrist laeuft der Prozess noch");
    uhr.vorstellen(1).catch(() => {});

    assert.equal(await beendet, 1);
    assert.ok(prozess.stdout.includes(GESAMTFRIST_ZEILE), `${GESAMTFRIST_ZEILE} fehlt in der Ausgabe:\n${prozess.stdout}`);
  },
);

test(
  "S3: nach vier Fuenfteln der Gesamtfrist ist die haengende Verbindung zu, und das Anlegen des Anrufs wird vor Exit 0 noch fertig geschrieben",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const aufbau = await starteMitHaengendemAnlegen(t);
    if (!aufbau) return;
    const { prozess, sperre, anfrage } = aufbau;
    const { uhr, beendet } = await stoppeBeiStehenderUhr(t, prozess);

    await uhr.vorstellen(TEILFRIST_MS);
    assert.equal(await anfrage, "abgebrochen", "die haengende Anfrage wird abgebrochen");
    await sperre.query("ROLLBACK");

    assert.equal(await beendet, 0, `Exit-Code nach dem Schreiben:\n${prozess.stdout}`);
    assert.equal((await sperre.query(ANRUFE_SQL, [ANRUFER])).rowCount, 1, "der angenommene Anruf steht nach dem Exit in der Datenbank");
  },
);
