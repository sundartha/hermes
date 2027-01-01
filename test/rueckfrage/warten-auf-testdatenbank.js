import pg from "pg";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

export const GRENZE = { timeout: 240_000 };
export const TAKT_MS = 250;
export const FRAGEN = ["Passt Donnerstag um zehn?"];
const RUHIGE_RUNDEN = 5;
const FAKTEN_AUS_DEM_AUFTRAG = ["Stammkunde seit 2020"];

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank, sqlWieHermes } = await import("../abrechnung/server-mit-testdatenbank.js");
poolAufTestdatenbank(await testdatenbankAlsRolleOhneSuperuser());

export const datenbank = { ausgeliehen: 0, offen: 0 };
const TestdatenbankPool = pg.Pool;
pg.Pool = class GezaehlterPool extends TestdatenbankPool {
  async connect() {
    datenbank.ausgeliehen += 1;
    datenbank.offen += 1;
    const verbindung = await super.connect();
    const loslassen = verbindung.release;
    verbindung.release = (...werte) => {
      verbindung.release = loslassen;
      datenbank.offen -= 1;
      loslassen(...werte);
    };
    return verbindung;
  }
};

export const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
const { makeAnrufAenderungen } = await import("../../src/consult/eingang.ts");

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

export async function datenbankRuhig() {
  for (let ruhig = 0; ruhig < RUHIGE_RUNDEN; ruhig += 1) {
    await naechsteRunde();
    if (datenbank.offen > 0) ruhig = -1;
  }
}

const echtenWeckerLoeschen = clearTimeout;

function uhrDieBeimLoeschenKeinenAnderenWeckerTrifft(t) {
  let vergangen = 0;
  const wecker = new Set();
  steuereTestUhr({ art: "anhalten" });
  t.mock.method(globalThis, "setTimeout", (aufwachen, ms) => {
    const gestellt = { faellig: vergangen + ms, aufwachen };
    wecker.add(gestellt);
    return gestellt;
  });
  t.mock.method(globalThis, "clearTimeout", (gestellt) => {
    if (!wecker.delete(gestellt)) echtenWeckerLoeschen(gestellt);
  });
  return {
    vorstellen(ms) {
      vergangen += ms;
      steuereTestUhr({ art: "vorstellen", ms });
      for (const gestellt of [...wecker].filter(({ faellig }) => faellig <= vergangen)) {
        wecker.delete(gestellt);
        gestellt.aufwachen();
      }
    },
  };
}

export const gemeinsameAbfrage = (liesStaende = speicher.anrufStaende) => makeAnrufAenderungen({ liesStaende, tickMs: TAKT_MS });

export function zeitAnhalten(t) {
  const uhr = uhrDieBeimLoeschenKeinenAnderenWeckerTrifft(t);
  const vergehen = async (ms) => {
    uhr.vorstellen(ms);
    await datenbankRuhig();
  };
  return {
    vergehen,
    async takte(anzahl) {
      for (let takt = 0; takt < anzahl; takt += 1) await vergehen(TAKT_MS);
    },
  };
}

let laufendeNummer = 0;
async function neuerKunde() {
  laufendeNummer += 1;
  const tenantId = `kunde_${laufendeNummer}`;
  await alsKunde(tenantId, "INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [tenantId]);
  return tenantId;
}

export async function laufenderAnruf(kunde) {
  const tenantId = kunde ?? (await neuerKunde());
  const { id: callId } = speicher.createCall({
    direction: "outbound",
    from: "+4930555000700",
    to: "+4915112340000",
    goal: "Termin",
    context: { key_facts: [...FAKTEN_AUS_DEM_AUFTRAG] },
    tenantId,
  });
  await speicher.persistCall(callId);
  return { callId, tenantId };
}

export async function alsKunde(tenantId, text, werte) {
  await sqlWieHermes("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  const { rows } = await sqlWieHermes(text, werte);
  await sqlWieHermes("SELECT set_config('app.current_tenant', '', false)");
  return rows;
}

export const andereInstanzFragt = ({ callId, tenantId }, questions = FRAGEN) =>
  alsKunde(tenantId, "UPDATE call SET consults = $2::jsonb WHERE id = $1", [callId, JSON.stringify([{ id: "c0", seq: 0, questions, status: "open" }])]);

export const andereInstanzSetzt = ({ callId, tenantId }, { status, auswertung }) =>
  alsKunde(tenantId, "UPDATE call SET status = $2, auswertung = $3 WHERE id = $1", [callId, status, auswertung]);

export function anhaltbar(liesStaende) {
  const lage = { gestartet: 0, tor: null, oeffnen: () => {} };
  return {
    lage,
    anhalten() {
      lage.tor = new Promise((oeffnen) => {
        lage.oeffnen = oeffnen;
      });
    },
    async liesStaende(callIds) {
      lage.gestartet += 1;
      await lage.tor;
      return liesStaende(callIds);
    },
  };
}
