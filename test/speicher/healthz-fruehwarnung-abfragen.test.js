import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import { mitRoutenServer } from "../anrufe/routen-server.js";
import { abfragenWaehrend } from "../gemeinsam/abfragen-zaehlen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const MS_PER_MINUTE = 60_000;
const WENIGE = 10;
const VIELE = 200;
const DAUER_S = 3_600;
const JETZT_MS = Date.parse("2026-12-10T12:00:00.000Z");
const UNLESBAR = "kein Zeitpunkt";
const CONFIG = { server: { deployedCommit: "b8c0ffee", webDistDir: "kein-web" } };
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
  started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'active', $4, '+4915112340005', 'Termin', $5, $6, ${DAUER_S}, 'telnyx')`;

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
const zaehler = { abfragen: 0 };
poolAufTestdatenbank({
  query: (text, werte) => {
    zaehler.abfragen += 1;
    return db.query(text, werte);
  },
  exec: (sql) => {
    zaehler.abfragen += 1;
    return db.exec(sql);
  },
});
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const { registerPublicRoutes } = await import("../../src/app.js");
const { macheFruehwarnung } = await import("../../src/routes/intern-anrufe-laufend.js");

const vorMinuten = (minuten) => new Date(JETZT_MS - minuten * MS_PER_MINUTE).toISOString();
const vergeben = { nr: 0 };

async function kundeMitLaufendemAnruf({ begonnen, abgehoben }) {
  vergeben.nr += 1;
  const tenantId = `t_hf_${String(vergeben.nr).padStart(4, "0")}`;
  const callId = `call_hf_${vergeben.nr}`;
  const absender = `+49305557${String(vergeben.nr).padStart(5, "0")}`;
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [tenantId]);
  await db.query(ANRUF_SQL, [callId, tenantId, `tok_${callId}`, absender, begonnen, abgehoben]);
  return { tenantId, callId };
}

async function beende({ tenantId, callId }) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  await db.query("UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1", [callId, vorMinuten(0)]);
}

async function healthzMitNeuerLesung() {
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  const router = express.Router();
  const fruehwarnung = macheFruehwarnung({ store: speicher, jetzt: () => JETZT_MS });
  registerPublicRoutes({ app: router, config: CONFIG, store: speicher, healthzOptionen: { fruehwarnung } });
  return mitRoutenServer(router, async (basis) => {
    const { abfragen, ergebnis } = await abfragenWaehrend(zaehler, async () => {
      const antwort = await abrufMitFrist(`${basis}/healthz`);
      assert.equal(antwort.status, HTTP_OK);
      return antwort.json();
    });
    return { abfragen, gemeldet: ergebnis.anrufeUeberHoechstdauer ?? 0 };
  });
}

const FAELLE = [
  { name: "vor 21 Minuten abgehoben", begonnen: () => vorMinuten(22), abgehoben: () => vorMinuten(21), gemeldet: 1 },
  { name: "vor 21 Minuten begonnen und nicht abgehoben", begonnen: () => vorMinuten(21), abgehoben: () => null, gemeldet: 1 },
  { name: "mit unlesbarem Abhebezeitpunkt", begonnen: () => vorMinuten(1), abgehoben: () => UNLESBAR, gemeldet: 1 },
  { name: "vor 25 Minuten begonnen, aber erst vor 19 Minuten abgehoben", begonnen: () => vorMinuten(25), abgehoben: () => vorMinuten(19), gemeldet: 0 },
  { name: "vor 21 Minuten abgehoben und schon beendet", begonnen: () => vorMinuten(22), abgehoben: () => vorMinuten(21), beendet: true, gemeldet: 0 },
];

for (const fall of FAELLE) {
  test(`Healthz: ein Anruf ${fall.name} zählt ${fall.gemeldet === 1 ? "" : "nicht "}als über der Höchstdauer`, async () => {
    const anruf = await kundeMitLaufendemAnruf({ begonnen: fall.begonnen(), abgehoben: fall.abgehoben() });
    if (fall.beendet) await beende(anruf);
    try {
      assert.equal((await healthzMitNeuerLesung()).gemeldet, fall.gemeldet);
    } finally {
      await beende(anruf);
    }
  });
}

test("Healthz: die Frühwarnung braucht bei 10 und bei 200 Kunden mit je einem laufenden Anruf gleich viele Abfragen", { timeout: ZEITGRENZE_MS }, async () => {
  const kunden = async (anzahl) => {
    await kundeMitLaufendemAnruf({ begonnen: vorMinuten(22), abgehoben: vorMinuten(21) });
    for (let nr = 1; nr < anzahl; nr += 1) await kundeMitLaufendemAnruf({ begonnen: vorMinuten(2), abgehoben: vorMinuten(1) });
  };
  await kunden(WENIGE);
  const wenige = await healthzMitNeuerLesung();
  await kunden(VIELE - WENIGE);
  const viele = await healthzMitNeuerLesung();

  assert.deepEqual([wenige.gemeldet, viele.gemeldet], [1, 2], "gemeldet werden die zu langen Anrufe aus der Datenbank");
  assert.ok(wenige.abfragen > 0, "die Frühwarnung muss die Datenbank gefragt haben");
  assert.equal(viele.abfragen, wenige.abfragen, `Abfragen je Abruf bei ${WENIGE} und bei ${VIELE} Kunden`);
});
