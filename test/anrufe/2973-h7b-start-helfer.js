import { BASE_ENV } from "../helpers.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { aufraeumenVormerken, vorlage } from "../pglite-helfer.js";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";

export const MANDANT = "t_start_h7b";
const ANRUFE_LESEN = "SELECT * FROM call WHERE tenant_id = $1";
const LAUFENDE_ANRUFE_LESEN = "FROM anruf_frist WHERE art = 'beginn'";
const ZAEHLER = { gelesen: 0, rueckfrageImGespraech: false };
const ANGENOMMEN_VOR_DER_FRAGE_MS = 60_000;
export const GELESEN_BEI_DER_UEBERNAHME = [];

export const BEENDETER_ANRUF = "call_h7b_beendet";
export const BEANTWORTETER_ANRUF = "call_h7b_beantwortet";
export const FREMDER_ANRUF = "call_h7b_nur_datenbank";
const TOTE_INSTANZ = "tote-instanz:00000000-0000-4000-8000-000000000042";
const OFFENE_FRAGE = { id: "c0", seq: 0, questions: ["Passt Donnerstag?"], status: "open", askedAt: new Date().toISOString(), answeredAt: null, answeredFacts: 0 };
const ANRUF_EINFUEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, max_duration_s, consults, instanz)
  VALUES ($1, $2, 'token', 'outbound', $6, $3, 3600, $4::jsonb, $5)`;

function zaehlendeDatenbank(db, scheiterndAb, nachNeuemAnruf) {
  const beobachtet = (ausfuehren) => async (text, ...rest) => {
    if (String(text).includes(LAUFENDE_ANRUFE_LESEN)) {
      ZAEHLER.gelesen += 1;
      if (ZAEHLER.gelesen === nachNeuemAnruf) await anrufNurInDerDatenbank(db);
      if (ZAEHLER.gelesen > scheiterndAb) throw new Error(LESEFEHLER);
    }
    if (String(text).startsWith(ANRUFE_LESEN) && ZAEHLER.gelesen > LESEN_VOR_DEN_RUECKFRAGEN) GELESEN_BEI_DER_UEBERNAHME.push(String(text));
    return ausfuehren(text, ...rest);
  };
  return new Proxy(db, {
    get(ziel, name) {
      const wert = Reflect.get(ziel, name).bind(ziel);
      return name === "query" || name === "exec" ? beobachtet(wert) : wert;
    },
  });
}

async function anrufNurInDerDatenbank(db) {
  const fragen = (status) => JSON.stringify([{ ...OFFENE_FRAGE, status }]);
  const jetzt = new Date().toISOString();
  await db.transaction(async (tx) => {
    await tx.query(`SELECT set_config('app.current_tenant', $1, true)`, [MANDANT]);
    await tx.query(ANRUF_EINFUEGEN, [FREMDER_ANRUF, MANDANT, jetzt, fragen("open"), TOTE_INSTANZ, "active"]);
    await tx.query(ANRUF_EINFUEGEN, [BEENDETER_ANRUF, MANDANT, jetzt, fragen("open"), TOTE_INSTANZ, "completed"]);
    await tx.query(ANRUF_EINFUEGEN, [BEANTWORTETER_ANRUF, MANDANT, jetzt, fragen("answered"), TOTE_INSTANZ, "active"]);
    if (!ZAEHLER.rueckfrageImGespraech) return;
    const angenommen = new Date(Date.parse(OFFENE_FRAGE.askedAt) - ANGENOMMEN_VOR_DER_FRAGE_MS).toISOString();
    await tx.query(`UPDATE call SET answered_at = $2 WHERE id = $1`, [FREMDER_ANRUF, angenommen]);
  });
}

export async function startMitDatenbank(scheiterndAb, nachNeuemAnruf = -1, { rueckfrageImGespraech = false, beiMeldung = () => {} } = {}) {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://start-h7b-attrappe.invalid/hermes"), {
    SESSION_SECRET: "start-h7b-signierwert",
  });
  ZAEHLER.gelesen = 0;
  GELESEN_BEI_DER_UEBERNAHME.length = 0;
  ZAEHLER.rueckfrageImGespraech = rueckfrageImGespraech;
  let store = null;
  const anlegen = aufraeumenVormerken(() => store);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE start_h7b_app NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE, USAGE ON SCHEMA public TO start_h7b_app;
    SET ROLE start_h7b_app;`);
  poolAufPglite(zaehlendeDatenbank(db, scheiterndAb, nachNeuemAnruf));
  store = await import("../../src/store.js");
  await store.oeffneSpeicher();
  store.load().tenants.push({ id: MANDANT, status: "active", kycLevel: "card", ownerName: "Start H7b" });
  store.save();
  await store.drainFlushes();
  const { legeNummernAn } = await import("../pg-helpers.js");
  await db.transaction((tx) =>
    legeNummernAn(tx, {
      numbers: [{
        id: "num_start_h7b",
        tenantId: MANDANT,
        e164: "+4915799990042",
        provider: "telnyx",
        status: "active",
        providerNumberId: "pnum_start_h7b",
        country: "DE",
        paymentIntentId: null,
      }],
    }),
  );
  const meldungen = [];
  const log = console.log;
  console.log = (...teile) => {
    meldungen.push(String(teile[0]));
    beiMeldung(String(teile[0]), db);
  };
  const ergebnis = await serverImportieren().then(
    (server) => ({ server }),
    (fehler) => ({ fehler }),
  );
  console.log = log;
  ergebnis.server?.close();
  await store.drainFlushes();
  return { ...ergebnis, db, meldungen };
}

export const LESEN_VOR_DEN_RUECKFRAGEN = 1;
export const LESEFEHLER = "Start ohne Datenbank (h7b-test)";
