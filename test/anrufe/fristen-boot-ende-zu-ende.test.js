import { test, after } from "node:test";
import assert from "node:assert/strict";
import { BASE_ENV } from "../helpers.js";
import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, serverImportieren, zwischenAusleihen } from "../abrechnung/server-mit-testdatenbank.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const MANDANT = "t_frist_boot";
const ANRUF = "call_frist_boot";
const CARRIER_ID = "CA_frist_boot";
const TELNYX_BASIS = "https://telnyx.frist-boot.invalid";
const KONTO = "AC_frist_boot";
const ZEITGRENZE_MS = 120_000;
const MAX_DAUER_S = 60;
const CAP_FAILURE_REASON = "max-duration-cap";

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://frist-boot-attrappe.invalid/hermes"), {
    SESSION_SECRET: "frist-boot-signierwert",
    TELNYX_API_KEY: "KEYtest-frist-boot",
    TELNYX_API_BASE: TELNYX_BASIS,
    TELNYX_ACCOUNT_SID: KONTO,
    FRISTEN_TAKT_MS: "40",
  });
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE frist_boot_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT CREATE, USAGE ON SCHEMA public TO frist_boot_app;
    SET ROLE frist_boot_app;`);
  const ausleihen = sitzungsSperre();
  poolAufTestdatenbank(db, { ausleihen });
  return zwischenAusleihen(db, ausleihen);
}

function aussenweltAbfangen() {
  const auflegen = [];
  globalThis.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (ziel.origin === TELNYX_BASIS && methode === "POST" && ziel.pathname.includes("/Calls/CA_frist_boot")) {
      auflegen.push(ziel.pathname.split("/").at(-1));
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${methode} ${ziel.origin}${ziel.pathname})`);
  };
  return auflegen;
}

async function mandantAnlegen() {
  const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
  await legeMandantAn(db, MANDANT, { kycLevel: "card", ownerName: "Frist Boot", ...kontingentSaat() });
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  await db.transaction((tx) =>
    legeNummernAn(tx, {
      numbers: [{
        id: "num_frist_boot",
        tenantId: MANDANT,
        e164: "+4915799990041",
        provider: "telnyx",
        status: "active",
        providerNumberId: "pnum_frist_boot",
        country: "DE",
      }],
    }),
  );
}

async function fremderAnruf(db, { id = ANRUF, carrierId = CARRIER_ID, fristIn }) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    await tx.query(
      `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at,
         provider, max_duration_s)
       VALUES ($1, $2, $3, $4, 'inbound', 'active', now()::text, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'telnyx', $5)`,
      [id, MANDANT, `tok_${id}`, carrierId, MAX_DAUER_S],
    );
    await setzeFrist((text, werte) => tx.query(text, werte), { callId: id, art: "hoechstdauer", inZeit: fristIn });
  });
}

async function zeile(db, id = ANRUF) {
  return db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    const { rows } = await tx.query("SELECT status, failure_reason, billed_at FROM call WHERE id = $1", [id]);
    return rows[0];
  });
}

let store = null;
const fehlerzeilen = [];
umgebungSetzen();
const { warteBis } = await import("../pg-helpers.js");
const db = await datenbankAnlegen(() => store);
const auflegen = aussenweltAbfangen();
const echtesError = console.error.bind(console);
console.error = (...teile) => {
  fehlerzeilen.push(teile.map(String).join(" "));
  echtesError(...teile);
};
store = await import("../../src/store/eingang.js");
await store.oeffneSpeicher();
await mandantAnlegen();
const server = await serverImportieren();

function beendetUndAbgerechnet(t, id) {
  return warteBis(t, { quellen: [testdatenbankAenderungen] }, async () => {
    const gelesen = await zeile(db, id);
    return gelesen?.status === "completed" && gelesen.billed_at !== null;
  });
}

after(() => {
  server.closeAllConnections();
  server.close();
});

test("Kriterium 1: ein vom Boot-Takt gefundener Anruf mit abgelaufener Frist, den dieser Prozess nie gesehen hat, endet mit dem Kappungsgrund, einmal aufgelegt, einmal abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremderAnruf(db, { fristIn: "-1 minute" });
  await beendetUndAbgerechnet(t, ANRUF);
  await store.schreibvorgaengeAbwarten();
  const ende = await zeile(db);
  assert.equal(ende.status, "completed");
  assert.equal(ende.failure_reason, CAP_FAILURE_REASON);
  assert.notEqual(ende.billed_at, null);
  assert.deepEqual(auflegen, [CARRIER_ID]);
});


test("Kriterium 1: ein Anruf, dessen Frist noch nicht abgelaufen ist, bleibt vom Boot-Takt unberuehrt, auch wenn daneben einer endet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const laeuft = "call_frist_boot_laeuft";
  await fremderAnruf(db, { id: laeuft, carrierId: "CA_frist_boot_laeuft", fristIn: "1 hour" });
  await fremderAnruf(db, { id: "call_frist_boot_zweit", carrierId: "CA_frist_boot_zweit", fristIn: "-1 second" });
  await beendetUndAbgerechnet(t, "call_frist_boot_zweit");
  assert.equal((await zeile(db, laeuft)).status, "active");
  assert.deepEqual(auflegen, [CARRIER_ID, "CA_frist_boot_zweit"]);
});
