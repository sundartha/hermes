import assert from "node:assert/strict";
import { test } from "node:test";

import { abfragenWaehrend } from "../gemeinsam/abfragen-zaehlen.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const ZEITGRENZE_MS = 240_000;
const WENIGE = 10;
const VIELE = 200;
const ZIEL = "+4915112340004";
const LIMIT = 10;
const LEASE_MS = 60_000;
const DAUER_S = 3_600;
const ZUKUNFT = "2099-01-01T00:00:00.000Z";
const VERGANGEN = "2020-01-01T00:00:00.000Z";
const VORSPANN_ARTEN = ["klingel", "wiedergabe", "elBein"];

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
const speicher = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { makeFristenLauf } = await import("../../src/anrufe/eingang.ts");

const kunde = (nr) => `t_fr_${String(nr).padStart(4, "0")}`;
const absender = (nr) => `+49305559${String(nr).padStart(5, "0")}`;

async function kundeMitLaufendemAnruf(nr) {
  const tenantId = kunde(nr);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [tenantId]);
  const { id: callId } = speicher.createCall({ direction: "outbound", from: absender(nr), to: ZIEL, goal: "Termin", tenantId, maxDurationS: DAUER_S });
  await speicher.persistCall(callId);
  await speicher.markAnswered(callId);
  await speicher.setzeGeldFrist({ callId, tenantId, faelligAt: ZUKUNFT });
  await speicher.setzeAbfrageFrist({ callId, tenantId, faelligAt: ZUKUNFT });
  await speicher.setzeUebergabeFrist({ callId, tenantId, faelligAt: ZUKUNFT });
  await speicher.vorspannZustand.anlegen({ tenantId, callId, token: `tok_${callId}`, text: "Hallo", ttlMs: LEASE_MS });
  for (const frist of VORSPANN_ARTEN) await speicher.setzeVorspannFrist({ tenantId, callId, frist, faelligAt: ZUKUNFT });
  return callId;
}

async function ganzeRunde() {
  const behandelt = [];
  const merke = (art) => async (wert) => {
    behandelt.push([art, wert]);
  };
  const lauf = makeFristenLauf({
    store: speicher,
    limitJeMandant: LIMIT,
    leaseMs: LEASE_MS,
    beende: merke("hoechstdauer"),
    minuten: {
      erschoepft: async ({ tenantId }) => {
        behandelt.push(["geld", tenantId]);
        return false;
      },
      beende: merke("geld"),
    },
    abfrage: { pollen: merke("abfrage") },
    uebergabe: { umleiten: merke("uebergabe") },
    vorspann: { bei: async ({ callId, frist }) => merke("vorspann")(`${callId}:${frist}`) },
  });
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  const { abfragen } = await abfragenWaehrend(zaehler, async () => {
    for (const takt of [lauf.takt, lauf.minutenTakt, lauf.abfrageTakt, lauf.uebergabeTakt, lauf.vorspannTakt]) {
      const { gelesen } = await takt();
      assert.equal(gelesen, true, "jede Art der Runde muss ihre Fristen lesen koennen");
    }
  });
  return { abfragen, behandelt };
}

test("Fristen-Takt: eine ganze Runde ohne faellige Frist braucht bei 10 und bei 200 Kunden mit je einem laufenden Anruf gleich viele Abfragen", { timeout: ZEITGRENZE_MS }, async () => {
  for (let nr = 0; nr < WENIGE; nr += 1) await kundeMitLaufendemAnruf(nr);
  const wenige = await ganzeRunde();
  let letzter = null;
  for (let nr = WENIGE; nr < VIELE; nr += 1) letzter = await kundeMitLaufendemAnruf(nr);
  const viele = await ganzeRunde();

  assert.deepEqual([wenige.behandelt, viele.behandelt], [[], []], "keine Frist ist faellig");
  assert.ok(wenige.abfragen > 0, "die Runde muss die Datenbank gefragt haben");
  assert.equal(viele.abfragen, wenige.abfragen, `Abfragen je Runde bei ${WENIGE} und bei ${VIELE} Kunden`);

  await speicher.setzeVorspannFrist({ tenantId: kunde(VIELE - 1), callId: letzter, frist: "klingel", faelligAt: VERGANGEN });
  assert.deepEqual((await ganzeRunde()).behandelt, [["vorspann", `${letzter}:klingel`]], "dieselbe Runde findet die eine faellige Frist des letzten Kunden");
});
