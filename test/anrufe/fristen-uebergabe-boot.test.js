import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BASE_ENV } from "../helpers.js";
import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, serverImportieren, zwischenAusleihen } from "../abrechnung/server-mit-testdatenbank.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const MANDANT = "t_uebergabe_boot";
const ANRUF = "call_uebergabe_boot";
const TRAEGER = "CA_uebergabe_boot";
const TELNYX_BASIS = "https://telnyx.uebergabe-boot.invalid";
const ZEITGRENZE_MS = 120_000;

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://uebergabe-boot-attrappe.invalid/hermes"), {
    SESSION_SECRET: "uebergabe-boot-signierwert",
    TELNYX_API_KEY: "KEYtest-uebergabe-boot",
    TELNYX_API_BASE: TELNYX_BASIS,
    TELNYX_ACCOUNT_SID: "AC_uebergabe_boot",
    FRISTEN_TAKT_MS: "40",
  });
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE uebergabe_boot_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT CREATE, USAGE ON SCHEMA public TO uebergabe_boot_app;
    SET ROLE uebergabe_boot_app;`);
  const ausleihen = sitzungsSperre();
  poolAufTestdatenbank(db, { ausleihen });
  return zwischenAusleihen(db, ausleihen);
}

const alsMandant = (db, arbeit) =>
  db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    return arbeit((anweisung, parameter) => tx.query(anweisung, parameter));
  });

const imMandanten = (db, anweisung, parameter = []) => alsMandant(db, async (sql) => (await sql(anweisung, parameter)).rows);

const fremderAnruf = (db, id) =>
  alsMandant(db, async (sql) => {
    await sql(
      `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, provider, max_duration_s,
         twilio_sid, cost_profile)
       VALUES ($1, $2, $3, 'inbound', 'active', now()::text, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'telnyx', 600, $4, 'telnyx_inbound_el_convai')`,
      [id, MANDANT, `tok_${id}`, TRAEGER],
    );
    await setzeFrist(sql, { callId: id, art: "uebergabe", inZeit: "-1 minute" });
  });

const anfragen = [];
const anfrageMeldungen = new EventEmitter();
let store = null;
umgebungSetzen();
const { warteBis } = await import("../pg-helpers.js");
const db = await datenbankAnlegen(() => store);
globalThis.fetch = async (url, optionen = {}) => {
  const ziel = new URL(String(url));
  if (ziel.origin !== TELNYX_BASIS) throw new Error(`Testaufbau: kein Zugriff nach außen (${ziel.origin}${ziel.pathname})`);
  const form = new URLSearchParams(String(optionen.body));
  anfragen.push({ pfad: ziel.pathname, status: form.get("Status"), url: form.get("Url") });
  anfrageMeldungen.emit("aenderung", "anfrage");
  return new Response("{}", { status: form.get("Url") ? 500 : 200 });
};
store = await import("../../src/store/eingang.ts");
await store.oeffneSpeicher();
const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
await legeMandantAn(db, MANDANT, { kycLevel: "card", ownerName: "Uebergabe Boot", ...kontingentSaat() });
await db.query("SELECT set_config('app.current_tenant', '', false)");
await db.transaction((tx) =>
  legeNummernAn(tx, {
    numbers: [{
      id: "num_uebergabe_boot",
      tenantId: MANDANT,
      e164: "+4915799990071",
      provider: "telnyx",
      status: "active",
      providerNumberId: "pnum_uebergabe_boot",
      country: "DE",
    }],
  }),
);
const server = await serverImportieren();
after(() => {
  server.closeAllConnections();
  server.close();
});

test("Kriterium 6: scheitert die Umleitung eines Anrufs, den dieser Prozess nie gesehen hat, legt der Boot-Takt das Traegerbein ueber die gelesene Zeile auf und leert die Frist", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremderAnruf(db, ANRUF);
  await warteBis(t, { quellen: [anfrageMeldungen] }, () => anfragen.some((anfrage) => anfrage.status === "completed"));
  const aufgelegt = anfragen.filter((anfrage) => anfrage.status === "completed");
  assert.deepEqual(aufgelegt.map((anfrage) => anfrage.pfad.split("/").at(-1)), [TRAEGER]);
  assert.ok(anfragen.some((anfrage) => anfrage.url === `${BASE_ENV.PUBLIC_URL}/voice/el-rueckfall?callId=${ANRUF}&quelle=frist`), JSON.stringify(anfragen));
  await warteBis(
    t,
    { quellen: [testdatenbankAenderungen] },
    async () => (await imMandanten(db, "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'uebergabe'", [ANRUF])).length === 0,
  );
});
