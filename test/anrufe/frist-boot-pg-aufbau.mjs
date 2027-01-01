import { after } from "node:test";
import { BASE_ENV } from "../helpers.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, serverImportieren, zwischenAusleihen } from "../abrechnung/server-mit-testdatenbank.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const TELNYX_BASIS = "https://telnyx.frist-boot-pg.invalid";

function umgebungSetzen(umgebung) {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://frist-boot-pg.invalid/hermes"), {
    SESSION_SECRET: "frist-boot-pg-signierwert",
    TELNYX_API_KEY: "KEYtest-frist-boot-pg",
    TELNYX_API_BASE: TELNYX_BASIS,
    TELNYX_ACCOUNT_SID: "AC_frist_boot_pg",
    FRISTEN_TAKT_MS: "40",
    ...umgebung,
  });
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE frist_boot_pg_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT CREATE, USAGE ON SCHEMA public TO frist_boot_pg_app;
    SET ROLE frist_boot_pg_app;`);
  const ausleihen = sitzungsSperre();
  poolAufTestdatenbank(db, { ausleihen });
  return zwischenAusleihen(db, ausleihen);
}

function aussenweltAbfangen() {
  const aufgelegt = [];
  globalThis.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (ziel.origin === TELNYX_BASIS && methode === "POST" && ziel.pathname.includes("/Calls/CA_")) {
      aufgelegt.push(ziel.pathname.split("/").at(-1));
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Testaufbau: kein Zugriff nach außen (${methode} ${ziel.origin}${ziel.pathname})`);
  };
  return aufgelegt;
}

async function mandantAnlegen(db, mandant) {
  const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
  await legeMandantAn(db, mandant, { kycLevel: "card", ownerName: "Frist Boot Pg", ...kontingentSaat() });
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  await db.transaction((tx) =>
    legeNummernAn(tx, {
      numbers: [{
        id: `num_${mandant}`,
        tenantId: mandant,
        e164: "+4915799990054",
        provider: "telnyx",
        status: "active",
        providerNumberId: `pnum_${mandant}`,
        country: "DE",
      }],
    }),
  );
}

export async function fristBootPgStarten({ mandant, umgebung = {}, vorDemServer = async () => {} }) {
  let store = null;
  umgebungSetzen(umgebung);
  const db = await datenbankAnlegen(() => store);
  const aufgelegt = aussenweltAbfangen();
  store = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
  await mandantAnlegen(db, mandant);
  await vorDemServer(db);
  const server = await serverImportieren();
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  const zeile = (callId) =>
    db.transaction(async (tx) => {
      await tx.query("SELECT set_config('app.current_tenant', $1, true)", [mandant]);
      const { rows } = await tx.query("SELECT status, failure_reason, billed_at FROM call WHERE id = $1", [callId]);
      return rows[0];
    });
  return { store, db, aufgelegt, zeile };
}
