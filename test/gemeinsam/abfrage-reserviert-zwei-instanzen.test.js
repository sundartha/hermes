import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { setzeFrist } from "./frist-setzen.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const MANDANT = "t_abfrage_reserviert";
const ANRUF = "call_abfrage_reserviert";
const TAKT_MS = 5_000;

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { makeFristenLauf } = await import("../../src/anrufe/eingang.ts");

async function anrufOhneInstanzMitFaelligerAbfrage() {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [MANDANT]);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     VALUES ($1, $2, 'tok_abfrage_reserviert', 'outbound', 'active', now()::text)`,
    [ANRUF, MANDANT],
  );
  await setzeFrist((text, werte) => db.query(text, werte), { callId: ANRUF, art: "abfrage", um: new Date(jetztMs()).toISOString() });
}

test("Gehört ein Anruf keiner laufenden Instanz und hat Instanz A gerade ElevenLabs nach ihm gefragt, fragt Instanz B frühestens 15 Sekunden später, auch bei einem Takt von 5 Sekunden", async () => {
  const gefragtVon = [];
  const instanz = (name) =>
    makeFristenLauf({
      store: speicher,
      beende: async () => {},
      limitJeMandant: 10,
      leaseMs: TAKT_MS,
      abfrage: { pollen: async () => gefragtVon.push(name) },
    });
  const [a, b] = [instanz("A"), instanz("B")];
  steuereTestUhr({ art: "anhalten" });
  await anrufOhneInstanzMitFaelligerAbfrage();

  await a.abfrageTakt();
  steuereTestUhr({ art: "vorstellen", ms: 14_999 });
  await b.abfrageTakt();
  assert.deepEqual(gefragtVon, ["A"], "Nach 14.999 ms ist der Anruf noch für Instanz A reserviert");

  steuereTestUhr({ art: "vorstellen", ms: 1 });
  await b.abfrageTakt();
  assert.deepEqual(gefragtVon, ["A", "B"], "Nach 15.000 ms ist die Reservierung vorbei");
});
