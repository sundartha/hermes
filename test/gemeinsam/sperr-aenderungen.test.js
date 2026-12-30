import assert from "node:assert/strict";
import test from "node:test";

import { warteBis } from "../pg-helpers.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";

const ZEITGRENZE = { timeout: 30_000 };
const SPERRE = 10312;
const SPERRE_NEHMEN_SQL = "SELECT pg_advisory_lock($1)";
const WARTET_SQL = "SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted AND waitstart IS NOT NULL";

async function bisPostgresDasWartenZeigt(t, beobachter, pid) {
  let zeilen = [];
  while (zeilen.length === 0) {
    t.signal.throwIfAborted();
    ({ rows: zeilen } = await beobachter.query(WARTET_SQL, [pid]));
  }
}

test("Sagt Postgres bei einer Nachfrage fälschlich, dass niemand wartet, bemerkt der Test die wartende Verbindung trotzdem", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const [halter, wartender, beobachter] = [await db.verbinden(), await db.verbinden(), await db.verbinden()];
  await halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  const wartet = wartender.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  await bisPostgresDasWartenZeigt(t, beobachter, wartender.processID);
  const sperren = await sperrAenderungen(t, db.adresse);
  const falscheAntworten = [[]];

  const gefunden = await warteBis(t, { quellen: [sperren] }, async () => {
    const wartende = falscheAntworten.shift() ?? (await sperren.wartendeHinter(halter.processID));
    return wartende.length > 0 && wartende;
  });

  assert.deepEqual(gefunden, [wartender.processID]);
  await halter.query("SELECT pg_advisory_unlock($1)", [SPERRE]);
  await wartet;
});

test("Wartet keine Verbindung, bleibt der Test bis zu seiner Zeitgrenze offen und wird dann rot", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const halter = await db.verbinden();
  await halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  const sperren = await sperrAenderungen(t, db.adresse);
  const zeitgrenze = new AbortController();
  let nachfragen = 0;

  const ergebnis = warteBis({ signal: zeitgrenze.signal }, { quellen: [sperren] }, async () => {
    const wartende = await sperren.wartendeHinter(halter.processID);
    nachfragen += 1;
    if (nachfragen === 2) zeitgrenze.abort();
    return wartende.length > 0;
  });

  await assert.rejects(ergebnis, /Bedingung bis zur Zeitgrenze des Tests nicht erfuellt; zuletzt gelesen: false/);
});
