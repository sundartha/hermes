import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import { gemeinsameUmgebung } from "./zwei-prozesse.js";

const GESAMTFRIST_MS = 2000;
const ZEITGRENZE_MS = 60_000;
const EXIT_BEI_GESAMTFRIST = 1;
const GESAMTFRIST_ZEILE = "[shutdown] Gesamtfrist abgelaufen - Exit 1";
const LANGE_GESAMTFRIST_MS = 4000;
const TEILFRIST_ZEILE = "[shutdown] Teilfrist abgelaufen - 1 offene Anfragen abgebrochen";
const GESCHRIEBEN_ZEILE = "[shutdown] Alle Schreibvorgänge abgeschlossen";
const ANRUFER = "+4915112340000";
const NUMMER_SQL = "SELECT e164 FROM number WHERE tenant_id = $1";
const CALL_TABELLE_SQL = "SELECT 'call'::regclass::oid::int AS relation";
const ANRUFE_SQL = "SELECT 1 FROM call WHERE direction = 'inbound' AND from_e164 = $1";

async function starteMitHaengendemAnlegen(t, gesamtfristMs) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  const prozess = await starteHermesAufEchtemPostgres(
    db.adresse,
    gemeinsameUmgebung(db.adresse, { SHUTDOWN_DRAIN_TIMEOUT_MS: String(gesamtfristMs) }),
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

test(
  "S4: haengt beim Stopp das Anlegen eines Anrufs, endet der Prozess nach der Gesamtfrist mit Exit 1 und Logzeile",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const aufbau = await starteMitHaengendemAnlegen(t, GESAMTFRIST_MS);
    if (!aufbau) return;
    const { prozess } = aufbau;

    const beginn = performance.now();
    const beendet = once(prozess.child, "exit");
    prozess.child.kill("SIGTERM");
    const [exitCode] = await beendet;
    const dauerMs = performance.now() - beginn;

    assert.ok(
      prozess.stdout.includes(GESAMTFRIST_ZEILE),
      `${GESAMTFRIST_ZEILE} fehlt in der Ausgabe:\n${prozess.stdout}`,
    );
    assert.equal(exitCode, EXIT_BEI_GESAMTFRIST, `${GESAMTFRIST_ZEILE}: Exit ${exitCode}`);
    assert.ok(dauerMs >= GESAMTFRIST_MS * 0.9, `Prozess endete schon nach ${dauerMs} ms`);
  },
);

test(
  "S3: nach der Teilfrist ist die haengende Verbindung zu, und das Anlegen des Anrufs wird vor Exit 0 noch fertig geschrieben",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const aufbau = await starteMitHaengendemAnlegen(t, LANGE_GESAMTFRIST_MS);
    if (!aufbau) return;
    const { prozess, sperre, anfrage } = aufbau;

    const beendet = once(prozess.child, "exit");
    prozess.child.kill("SIGTERM");

    assert.equal(await anfrage, "abgebrochen", "die haengende Anfrage wird abgebrochen");
    await sperre.query("ROLLBACK");
    const [exitCode] = await beendet;

    assert.ok(prozess.stdout.includes(TEILFRIST_ZEILE), `${TEILFRIST_ZEILE} fehlt:\n${prozess.stdout}`);
    assert.equal(exitCode, 0, `Verbindung wurde erst mit dem Prozessende zu:\n${prozess.stdout}`);
    assert.equal((await sperre.query(ANRUFE_SQL, [ANRUFER])).rowCount, 1, "der angenommene Anruf steht nach dem Exit in der Datenbank");
    assert.ok(prozess.stdout.includes(GESCHRIEBEN_ZEILE), `${GESCHRIEBEN_ZEILE} fehlt:\n${prozess.stdout}`);
  },
);
