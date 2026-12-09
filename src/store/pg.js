import { createHash } from "node:crypto";
import { config } from "../config.ts";
import { flushAnfang, startFrist } from "../utils/pg-pool.ts";
import { messeSpeichern } from "../utils/betriebsmessung.ts";
import * as ops from "./state-ops.js";
import { EIGENE_KENNUNG } from "./instanz-besitz.js";
import { BOOTSTRAP_TENANT_ID, KYC_LEVEL } from "../begriffe/mandant.ts";
import { ANRUF_AKTIV, ANRUF_ZUSTAENDE, anrufZustandVon } from "../begriffe/anruf-zustand.ts";
import { DEFAULT_PROVIDER } from "../begriffe/nummern-vergabe.ts";
import { emptyUsage } from "./leerzustaende.js";
import { migrate } from "../db/migrate.js";
import {
  hydratedCostCents,
  inMandantTransaktion,
  nutzungAuffrischen,
  nutzungGeladen,
  offeneNutzungSchreiben,
  reserveSpiegelFreigeben,
  reserveSpiegelOffen,
  reserveSpiegelVersuchen,
} from "./nutzung-pg.js";
import { backfillGreetingNotices } from "./greeting-notice-migration.js";
import { mitZeitgrenze } from "./webhook-zustellung.js";
import { macheAnrufpauseSql } from "./anrufpause-sql.js";
import { macheAnrufKostenBuchen } from "./anruf-kosten-sql.ts";
import { macheAusfallSql } from "./ausfall-sql.js";
import { macheProfilSql } from "./profil-sql.js";
import { macheAnrufeSql } from "./anrufe.js";
import { macheAnrufAnlegen } from "./anruf-anlegen-sql.ts";
import { macheAnrufAnlegenZuruecknehmen } from "./anruf-anlegen-zuruecknehmen.ts";
import { macheAnrufZeileAendern } from "./anruf-zeile-aendern-sql.ts";
import { setzeZusammenfassung as zusammenfassungImBestand } from "./anruf-ende.ts";
import { macheAnrufExport } from "./anruf-export-sql.js";
import { macheAktiveAnrufeSql } from "./aktive-anrufe-sql.js";
import { macheAnrufNummernSql } from "./anruf-nummern-sql.js";
import { macheAnrufSucheSql } from "./anruf-suche-sql.js";
import { macheAnrufePosteingangSql } from "./posteingang-anrufe-sql.js";
import { macheAktionspunkteSql, offenesPosteingangSchreiben, inDatenbankMerken } from "./posteingang-sql.js";
import { macheRueckfrageSql } from "./rueckfrage-sql.js";
import { macheMandantAnleger } from "./mandant-anlegen-sql.ts";
import { macheMandantSql, SPALTE_JE_SCHLUESSEL, sperreSchreiben } from "./mandant-sql.js";
import { macheKalenderSql } from "./kalender-sql.js";
import { macheMeterVormerkungSql } from "./meter-vormerkung-sql.ts";
import { macheKostenvergleichSql } from "./kostenvergleich-sql.js";
import { macheTenantBudgetSql } from "./tenant-budget-sql.ts";
import { belegeUebernehmen, kostenbelegeLesen, macheKostenbelegeSql } from "./kostenbelege-sql.ts";
import { ereignisseUebernehmen, macheNutzungsereignisSql, zeileZuNutzungsereignis } from "./nutzungsereignis-sql.ts";
import { macheTtsZaehlerSql } from "./tts-zaehler-sql.js";
import { empfaengerAbmelden, empfaengerAnhaengen, empfaengerBestaetigen, empfaengerEntfernen } from "./newsletter-liste-sql.ts";
import { machePlattformNutzungSql } from "./plattform-nutzung-sql.ts";
import { macheNummernSql } from "./nummern-sql.js";
import { macheNummernSichern } from "./nummern-sichern-sql.ts";
import { macheOffeneSprachminutenSql } from "./offene-sprachminuten-sql.ts";
import { macheAuftraegeSchreiber } from "./auftraege-schreiber-sql.ts";
import { reserveZeileFreigeben } from "./budget-reserve-pg.js";
import { macheNummernSchreiber } from "./nummern-schreiber-sql.ts";
import {
  einstellungenSchreiben,
  innerhalbFrist,
  macheEinstellungenSchreiber,
  rowToSettings,
} from "./einstellungen-sql.js";
import { jetztDatum } from "../utils/zeitquelle.ts";

export { BOOTSTRAP_TENANT_ID };
export { macheSpeicherSperre } from "./sperre.js";

const ACTIVE_CALL_BY_ID_SQL = `SELECT * FROM call WHERE id = $1 AND status = $2`;
const SCHLUESSEL_SUCHEN_SQL = `SELECT call_id, tenant_id FROM anruf_schluessel WHERE art = $1 AND wert_hash = $2`;
const CALL_ZEILE_SQL = `SELECT * FROM call WHERE id = $1`;
const SCHLUESSEL_MANDANT_SQL = `SELECT tenant_id FROM anruf_schluessel WHERE call_id = $1 LIMIT 1`;
const SCHLUESSEL_ARTEN = { streamToken: "stream_token", twilioSid: "twilio_sid" };
const schluesselHash = (wert) => createHash("sha256").update(String(wert)).digest("hex");

async function schluesselZu(client, id) {
  const nachId = (await client.query(SCHLUESSEL_MANDANT_SQL, [id])).rows;
  if (nachId.length > 0) return { callId: id, tenantId: nachId[0].tenant_id };
  const nachSid = (await client.query(SCHLUESSEL_SUCHEN_SQL, [SCHLUESSEL_ARTEN.twilioSid, schluesselHash(id)])).rows;
  return nachSid.length > 0 ? { callId: nachSid[0].call_id, tenantId: nachSid[0].tenant_id } : null;
}

async function mitStartFrist(client, arbeit) {
  const { anheben, zuruecksetzen } = startFrist();
  await client.query(anheben.text, anheben.params);
  try {
    return await arbeit();
  } finally {
    await client.query(zuruecksetzen.text, zuruecksetzen.params);
  }
}

const einstellungenJeZustand = new WeakMap();

export function einstellungenNachladenVon(zustand, tenantId) {
  return einstellungenJeZustand.get(zustand).nachladen(tenantId);
}

const nutzungJeZustand = new WeakMap();

export function nutzungAuffrischenVon(zustand, tenantId) {
  return nutzungJeZustand.get(zustand)(tenantId);
}

const tarifDeckeJeZustand = new WeakMap();

const ereignisPflichtJeZustand = new WeakMap();

const ereignisEinmalJeZustand = new WeakMap();

const anrufKostenJeZustand = new WeakMap();

const meterVormerkungJeZustand = new WeakMap();

export const pflichtSchreibwegeVon = (speicher) => ({
  tarifDeckeSchreiben: (tenantId) => tarifDeckeJeZustand.get(speicher.load())(tenantId),
  recordUsageEventBestaetigt: (eingabe) => ereignisPflichtJeZustand.get(speicher.load())(eingabe),
  recordUsageEventOhneVormerkung: (eingabe) => ereignisEinmalJeZustand.get(speicher.load())(eingabe),
  bucheAnrufKosten: (eingabe) => anrufKostenJeZustand.get(speicher.load())(eingabe),
  meterVormerkung: () => meterVormerkungJeZustand.get(speicher.load()),
});

async function ereignisEinmalSchreiben({ state, nutzungsereignisse }, eingabe) {
  const ereignis = ops.baueUsageEvent(state, eingabe);
  if (state.usageEvents.includes(ereignis)) return;
  if (await nutzungsereignisse.schreibenEinmal(ereignis)) ereignisseUebernehmen(state.usageEvents, [ereignis]);
}

async function tarifDeckeSchreiben({ state, tenantBudget }, tenantId) {
  const abgeleitet = ops.deriveTenantBudgetFromPlan(state, tenantId, config.billing);
  if (abgeleitet) await tenantBudget.schreibenPflicht(tenantId, abgeleitet);
}

const anrufpauseJeZustand = new WeakMap();

export { macheRueckfrageSql };

export function anrufpauseGelesenVon(zustand) {
  return anrufpauseJeZustand.get(zustand).lesen();
}

export function anrufpauseSetzen(speicher, an) {
  const { schreiben } = anrufpauseJeZustand.get(speicher.load());
  return ops.anrufpauseSetzen(speicher, an, schreiben);
}

const nummernSchreiber = macheNummernSchreiber({
  e164: "e164",
  provider: "provider",
  status: "status",
  providerNumberId: "provider_number_id",
  paymentIntentId: "payment_intent_id",
  country: "country",
  monthlyCostCents: "monthly_cost_cents",
  providerAgentPhoneNumberId: "provider_agent_phone_number_id",
  elInboundTrunkBelegtAt: "el_inbound_trunk_belegt_at",
  elInboundTrunkZugangFp: "el_inbound_trunk_zugang_fp",
});

const auftraegeSchreiber = macheAuftraegeSchreiber();

const mandantJeZustand = new WeakMap();
const geschriebeneAnrufe = new WeakMap();

function anrufAbdruck(call, tenantId) {
  return JSON.stringify(callRowValues(call, tenantId));
}

function anrufAlsGelesen(call) {
  geschriebeneAnrufe.set(call, anrufAbdruck(call, call.tenantId));
  return call;
}

const STAMMDATEN_SPALTEN = Object.freeze({
  ownerName: "owner_name",
  firstName: "first_name",
  country: "country",
  timezone: "timezone",
  privateNumber: "private_number",
  newsletterConsent: "newsletter_consent",
  newsletterConsentAt: "newsletter_consent_at",
  widerrufBeginnAt: "widerruf_beginn_at",
  widerrufBeginnVersion: "widerruf_beginn_version",
  widerrufBestaetigtAbo: "widerruf_bestaetigt_abo",
});

function anbinden(zustand, { einstellungen, profil, anrufpause, mandant, nutzung, tarifDecke, ereignisPflicht, ereignisEinmal, anrufKosten, meterVormerkung }) {
  nutzungJeZustand.set(zustand, nutzung);
  tarifDeckeJeZustand.set(zustand, tarifDecke);
  ereignisPflichtJeZustand.set(zustand, ereignisPflicht);
  ereignisEinmalJeZustand.set(zustand, ereignisEinmal);
  anrufKostenJeZustand.set(zustand, anrufKosten);
  meterVormerkungJeZustand.set(zustand, meterVormerkung);
  einstellungenJeZustand.set(zustand, {
    nachladen: async (tenantId) => {
      const [lesbar] = await Promise.all([einstellungen.nachladen(tenantId), profil.nachladen(tenantId)]);
      return lesbar;
    },
  });
  anrufpauseJeZustand.set(zustand, anrufpause);
  mandantJeZustand.set(zustand, mandant);
}

export function mandantSperreGelesenVon(zustand, tenantId) {
  return mandantJeZustand.get(zustand).sperreLesen(tenantId);
}

async function flushMitEinzelschreibern(client, snapshot, optionen) {
  let flushFehler = null;
  try {
    await flush(client, snapshot, optionen);
  } catch (fehler) {
    flushFehler = fehler;
  }
  const anrufeFehler = await offeneAnrufeSchreiben(client, snapshot, optionen.gebunden);
  const nutzungFehler = await offeneNutzungSchreiben(client, snapshot);
  const posteingangFehler = await offenesPosteingangSchreiben(client, snapshot);
  const fehler = flushFehler ?? anrufeFehler ?? nutzungFehler ?? posteingangFehler;
  if (fehler) throw fehler;
}

export function makePgStore(runner, { prepareSchema = migrate, einstellungenFristMs, kennung } = {}) {
  let state = null;
  let flushChain = Promise.resolve();
  let lastFlushError = null;
  const gebunden = new Set();
  const eigene = new Set();
  const anleger = macheMandantAnleger({
    ...SPALTE_JE_SCHLUESSEL,
    ...STAMMDATEN_SPALTEN,
    newsletterRecipients: "newsletter_recipients",
    newsletterConfirmMailLog: "newsletter_confirm_mail_log",
  });

  function requireState() {
    if (!state) throw new Error("pg-Store nicht initialisiert - erst await store.init() aufrufen");
    return state;
  }

  async function init() {
    gebunden.clear();
    eigene.clear();
    state = await runner.withClient((client) =>
      mitStartFrist(client, () => aufbauen(client, prepareSchema, (kennungen) => anleger.zuruecksetzen(kennungen))),
    );
    inDatenbankMerken(state.notifications);
    const { tenantBudget, nutzungsereignisse } = kontext;
    const nutzung = (tenantId) => nutzungAuffrischen({ einreihen, state, tenantId, tenantBudget });
    const tarifDecke = (tenantId) => tarifDeckeSchreiben({ state, tenantBudget }, tenantId);
    const ereignisPflicht = (eingabe) => nutzungsereignisse.schreibenPflicht(ops.recordUsageEvent(state, eingabe));
    const ereignisEinmal = (eingabe) => ereignisEinmalSchreiben({ state, nutzungsereignisse }, eingabe);
    const anrufKosten = macheAnrufKostenBuchen({ einreihen, state, auffrischen: nutzung, jetzt: () => jetztDatum().toISOString() });
    anbinden(state, { einstellungen, profil, anrufpause: macheAnrufpauseSql(optionen), mandant, nutzung, tarifDecke, ereignisPflicht, ereignisEinmal, anrufKosten, meterVormerkung: macheMeterVormerkungSql({ einreihen }) });
    return state;
  }

  function save(preFlush) {
    const snapshot = requireState();
    flushChain = flushChain
      .then(() => messeSpeichern(() => runner.withClient((client) => flushMitEinzelschreibern(client, snapshot, { preFlush, gebunden, anleger }))))
      .then(
        () => {
          lastFlushError = null;
        },
        (err) => {
          lastFlushError = err;
          console.error("[pg] Flush fehlgeschlagen:", err.message);
        },
      );
    return flushChain;
  }

  function einreihen(arbeit) {
    const ergebnis = flushChain.then(() => runner.withClient(arbeit));
    flushChain = ergebnis.then(
      () => {},
      () => {},
    );
    return ergebnis;
  }

  const optionen = { einreihen, runner, requireState, fristMs: einstellungenFristMs };
  const einstellungen = macheEinstellungenSchreiber(optionen);
  const mandant = macheMandantSql({ ...optionen, stammdatenSpalten: STAMMDATEN_SPALTEN });
  const profil = macheProfilSql({ ...optionen, innerhalbFrist });
  const ausfallSql = macheAusfallSql(optionen);
  const nummernSql = macheNummernSql({ ...optionen, zeileZuNummer: rowToNumber, kennung });
  const anrufZeileAendern = macheAnrufZeileAendern({ einreihen, schluesselZu, anrufAusZeile });
  const { nummernSichern, nummernWiederholen } = macheNummernSichern({ ...optionen, anleger, nummernSchreiber, auftraegeSchreiber });
  const anlegenGescheitert = new Set();
  const anrufAnlegen = anlegenMitMerkmal({ einreihen, anlegenGescheitert });

  async function drainFlushes() {
    let ref = flushChain;
    for (;;) {
      await ref;
      if (flushChain === ref) break;
      ref = flushChain;
    }
    if (lastFlushError) throw lastFlushError;
  }

  const suche = macheAnrufSuche({ runner, requireState, gebunden, eigene });

  const kontext = { requireState, save, runner, gebunden, eigene, anleger, kostenvergleich: macheKostenvergleichSql({ einreihen }), ttsZaehler: macheTtsZaehlerSql({ einreihen, runner }), plattformNutzung: machePlattformNutzungSql({ einreihen, runner }), kalender: macheKalenderSql({ einreihen }), tenantBudget: macheTenantBudgetSql({ einreihen }), kostenbelege: macheKostenbelegeSql({ einreihen }), nutzungsereignisse: macheNutzungsereignisSql({ einreihen }), ...suche, einstellungen, profil, mandant, einreihen, anrufe: macheAnrufeSql({ runner, einreihen, lese: suche.leseAnrufUngebunden, anhaengen: suche.leseAnrufMitClient }), anrufExport: macheAnrufExport({ runner, zeilenZuAnrufen }), aktiveAnrufe: macheAktiveAnrufeSql({ runner, zeilenZuAnrufen, eigene }), anrufNummern: macheAnrufNummernSql({ runner }), anrufSuche: macheAnrufSucheSql({ runner, zeilenZuAnrufen, geschrieben: () => flushChain }), posteingangAnrufe: macheAnrufePosteingangSql({ runner, zeilenZuAnrufen }), posteingang: macheAktionspunkteSql({ runner, einreihen, schluesselZu }) };
  Object.assign(kontext, { nummernSichern, anlegenGescheitert });

  return {
    init,
    ausfallSql: () => ausfallSql,
    nummernSql: () => nummernSql,
    nummernSichern,
    nummernWiederholen,
    load: () => requireState(),
    save,
    drainFlushes,
    newId: ops.newId,
    ...anrufStatusMethoden({ ...kontext, anrufAnlegen, anlegenZuruecknehmen: macheAnrufAnlegenZuruecknehmen(runner) }),
    ...anrufBelegMethoden({ ...kontext, anrufZeileAendern }),
    ...rueckfrageRechercheMethoden({ ...kontext, anrufZeileAendern }),
    ...aktionKalenderMethoden(kontext),
    ...kostenBudgetMethoden(kontext),
    ...mandantBudgetMethoden(kontext),
    ...aboAbrechnungMethoden(kontext),
    ...mandantEinstellungenMethoden(kontext),
    ...verwaltungMethoden(kontext),
    ...nummerMethoden({ requireState, runner, nummernSql, anleger }),
    ...plattformBindungMethoden(kontext),
  };
}

async function anrufAusZeile(client, row) {
  const callId = row.id;
  const segRows = (
    await client.query(`SELECT * FROM transcript_segment WHERE call_id = $1 ORDER BY id ASC`, [callId])
  ).rows;
  const itemRows = (
    await client.query(`SELECT * FROM action_item WHERE call_id = $1 ORDER BY seq DESC`, [callId])
  ).rows;
  return rowToCall(row, groupTranscripts(segRows), groupActionItemIds(itemRows));
}

function anrufEinsetzen({ state, eigene }, gelesen) {
  const call = anrufAlsGelesen(gelesen);
  const raced = ops.getCall(state, call.id);
  if (raced && eigene.has(call.id)) return raced;
  if (raced) state.calls.splice(state.calls.indexOf(raced), 1, call);
  else state.calls.push(call);
  eigene.add(call.id);
  return call;
}

async function anrufAnhaengen({ client, state, eigene }, row) {
  return anrufEinsetzen({ state, eigene }, await anrufAusZeile(client, row));
}


function macheAnrufSuche({ runner, requireState, gebunden, eigene }) {
  async function uebernehmen(client, state, row) {
    const call = await anrufAnhaengen({ client, state, eigene }, row);
    gebunden.add(call.id);
    return call;
  }

  async function attachActiveCallRow(sql, lookupValue) {
    try {
      const state = requireState();
      return await runner.withClient(async (client) => {
        for (const tenant of state.tenants) {
          await setTenant(client, tenant.id);
          const rows = (await client.query(sql, [lookupValue, ANRUF_AKTIV])).rows;
          if (rows.length > 0) return await uebernehmen(client, state, rows[0]);
        }
        return null;
      });
    } catch (err) {
      console.error("[pg] attachActiveCall fehlgeschlagen:", err.message);
      throw err;
    }
  }

  async function spiegelAusDatenbankErsetzen(client, state, row) {
    const raced = ops.getCall(state, row.id);
    if (!raced || !eigene.has(row.id)) return;
    const call = anrufAlsGelesen(await anrufAusZeile(client, row));
    state.calls.splice(state.calls.indexOf(raced), 1, call);
    gebunden.delete(row.id);
  }

  async function attachActiveCallImMandanten(callId, mandant) {
    try {
      const state = requireState();
      return await runner.withClient(async (client) => {
        await setTenant(client, mandant);
        const [row] = (await client.query(CALL_ZEILE_SQL, [callId])).rows;
        if (!row) return null;
        if (row.status === ANRUF_AKTIV) return await uebernehmen(client, state, row);
        await spiegelAusDatenbankErsetzen(client, state, row);
        return null;
      });
    } catch (err) {
      console.error("[pg] attachActiveCall im Mandanten fehlgeschlagen:", err.message);
      throw err;
    }
  }

  async function attachActiveCallByKey(art, wert) {
    try {
      const state = requireState();
      return await runner.withClient(async (client) => {
        const keys = (await client.query(SCHLUESSEL_SUCHEN_SQL, [art, schluesselHash(wert)])).rows;
        for (const key of keys) {
          await setTenant(client, key.tenant_id);
          const rows = (await client.query(ACTIVE_CALL_BY_ID_SQL, [key.call_id, ANRUF_AKTIV])).rows;
          if (rows.length > 0) return await uebernehmen(client, state, rows[0]);
        }
        return null;
      });
    } catch (err) {
      console.error("[pg] attachActiveCall nach Schluessel fehlgeschlagen:", err.message);
      throw err;
    }
  }

  async function anrufLesen(client, id) {
    const schluessel = await schluesselZu(client, id);
    if (!schluessel) return null;
    await setTenant(client, schluessel.tenantId);
    const rows = (await client.query(CALL_ZEILE_SQL, [schluessel.callId])).rows;
    return rows.length > 0 ? await anrufAusZeile(client, rows[0]) : null;
  }

  async function leseAusDatenbank(id, uebernehmen, client) {
    const state = requireState();
    const bekannt = ops.getCall(state, id);
    if (bekannt && eigene.has(bekannt.id)) return bekannt;
    try {
      const lesen = client ? { withClient: (fn) => fn(client) } : runner;
      const gelesen = await mitZeitgrenze(lesen, { arbeit: (frisch) => anrufLesen(frisch, id), nurFrist: true });
      return gelesen ? uebernehmen(state, gelesen) : null;
    } catch (err) {
      console.error("[pg] leseCall fehlgeschlagen:", err.message);
      throw err;
    }
  }

  const leseAnrufMitClient = (id, client) => leseAusDatenbank(id, (state, gelesen) => anrufEinsetzen({ state, eigene }, gelesen), client);
  const leseAnruf = (id) => leseAnrufMitClient(id);
  const leseAnrufUngebunden = (id) => leseAusDatenbank(id, (_state, gelesen) => gelesen);
  const leseAnrufAusDatenbank = async (id) => {
    try {
      return await mitZeitgrenze(runner, { arbeit: (frisch) => anrufLesen(frisch, id), nurFrist: true });
    } catch (err) {
      console.error("[pg] leseCall fehlgeschlagen:", err.message);
      throw err;
    }
  };
  const leseAnrufFuerAnzeige = (id) => anzeigeAbgleich({ runner, eigene, lese: leseAnrufUngebunden, anrufLesen }, id);
  return { attachActiveCallRow, attachActiveCallImMandanten, attachActiveCallByKey, leseAnruf, leseAnrufMitClient, leseAnrufUngebunden, leseAnrufAusDatenbank, leseAnrufFuerAnzeige };
}

async function anzeigeAbgleich({ runner, eigene, lese, anrufLesen }, id) {
  const bekannt = await lese(id);
  if (!bekannt || bekannt.elNachlaufStartedAt || !eigene.has(bekannt.id)) return bekannt;
  try {
    const gelesen = await mitZeitgrenze(runner, { arbeit: (frisch) => anrufLesen(frisch, id), nurFrist: true });
    return anzeigeStand(bekannt, gelesen);
  } catch (err) {
    console.error("[pg] leseCall fehlgeschlagen:", err.message);
    return bekannt;
  }
}

function beendeteKopieStand(bekannt, gelesen) {
  const stand = { ...bekannt, transcript: gelesen.transcript };
  for (const feld of ["answeredAt", "endedAt", "summary", "failureReason"]) stand[feld] = bekannt[feld] || gelesen[feld];
  return stand;
}

function abgebrochenStand(mitNachlauf, gelesen) {
  return { ...mitNachlauf, status: "completed", endedAt: gelesen.endedAt || mitNachlauf.endedAt, failureReason: null };
}

function anzeigeStand(bekannt, gelesen) {
  const mitNachlauf = gelesen?.elNachlaufStartedAt ? { ...bekannt, elNachlaufStartedAt: gelesen.elNachlaufStartedAt } : bekannt;
  if (!gelesen || gelesen.status === ANRUF_AKTIV) return mitNachlauf;
  if (bekannt.status === "failed" && gelesen.status === "cancelled") return abgebrochenStand(mitNachlauf, gelesen);
  if (bekannt.status !== ANRUF_AKTIV && gelesen.transcript.length <= bekannt.transcript.length) return mitNachlauf;
  if (bekannt.status !== ANRUF_AKTIV) return beendeteKopieStand(mitNachlauf, gelesen);
  const { status, answeredAt, endedAt, summary, failureReason, transcript } = gelesen;
  return { ...mitNachlauf, status, answeredAt, endedAt, summary, failureReason, transcript };
}

async function loesen(gebunden, callId, schreiben) {
  const ergebnis = await schreiben;
  gebunden.delete(callId);
  return ergebnis;
}

function entbindeEntfernte(mengen, state) {
  for (const menge of mengen)
    for (const callId of menge) if (!ops.getCall(state, callId)) menge.delete(callId);
}

async function ensureTenantLaden({ requireState, runner, anleger }, tenantId) {
  try {
    const state = requireState();
    return await runner.withClient(async (client) => {
      const statusRows = (
        await client.query(`SELECT status FROM tenant WHERE id = $1`, [tenantId])
      ).rows;
      if (statusRows.length === 0) return false;
      anleger.alsBekannt(tenantId);
      const present = ops.findTenant(state, tenantId);
      if (present) {
        present.status = statusRows[0].status;
        return true;
      }
      const full = (
        await client.query(`SELECT ${TENANT_COLUMNS} FROM tenant WHERE id = $1`, [tenantId])
      ).rows[0];
      const raced = ops.findTenant(state, tenantId);
      if (raced) {
        raced.status = full.status;
        return true;
      }
      state.tenants.push(rowToTenant(full));
      await hydrateTenant(client, state, tenantId);
      return true;
    });
  } catch (err) {
    console.error("[pg] ensureTenant fehlgeschlagen:", err.message);
    return false;
  }
}

function nummerMethoden({ requireState, runner, nummernSql, anleger }) {
  return {
    nummerAlsGelesen: nummernSchreiber.alsGelesen,
    auftragAlsGelesen: auftraegeSchreiber.alsGelesen,
    async nummerNachladen(e164) {
      const nummer = await nummernSql.nachladen(e164);
      if (!nummer || !(await ensureTenantLaden({ requireState, runner, anleger }, nummer.tenantId))) return false;
      const state = requireState();
      const vorhanden = ops.findNumber(state, nummer.id);
      if (vorhanden) nummernSchreiber.alsGelesen(vorhanden, nummer);
      else state.numbers.push(nummer);
      return true;
    },
  };
}

function plattformBindungMethoden({ requireState, plattformNutzung }) {
  return {
    plattformBindungenNachladen: () => plattformNutzung.nachladen(requireState().platformNumberUse),
    plattformBindungenSchreiben: () => plattformNutzung.schreiben(requireState().platformNumberUse),
    async mitPlattformBindungen(arbeit) {
      const spiegel = requireState().platformNumberUse;
      await plattformNutzung.nachladen(spiegel);
      const ergebnis = arbeit();
      await plattformNutzung.schreiben(spiegel);
      return ergebnis;
    },
  };
}

function anrufStatusMethoden({ requireState, save, gebunden, eigene, attachActiveCallRow, attachActiveCallImMandanten, attachActiveCallByKey, leseAnruf, leseAnrufUngebunden, leseAnrufAusDatenbank, leseAnrufFuerAnzeige, anrufAnlegen, anlegenZuruecknehmen, anrufe, posteingang, posteingangAnrufe }) {
  return {
    createCall(input) {
      const call = ops.createCall(requireState(), { ...input, instanz: EIGENE_KENNUNG });
      gebunden.add(call.id);
      eigene.add(call.id);
      save();
      anrufAnlegen.beginne(call);
      return call;
    },
    async persistCall(callId) {
      const state = requireState();
      const call = ops.getCall(state, callId);
      try {
        await anrufAnlegen.bestaetige(callId);
      } catch (err) {
        state.calls.splice(state.calls.indexOf(call), 1);
        gebunden.delete(callId);
        eigene.delete(callId);
        await anlegenZuruecknehmen(call);
        throw err;
      }
    },
    getCall(id) {
      const treffer = ops.getCall(requireState(), id);
      return treffer && eigene.has(treffer.id) ? treffer : null;
    },
    anrufHierBewacht: (id) => gebunden.has(id),
    leseCall: leseAnruf,
    leseCallAusDatenbank: leseAnrufAusDatenbank,
    leseCallUngebunden: (id, { fuerAnzeige = false } = {}) => (fuerAnzeige ? leseAnrufFuerAnzeige(id) : leseAnrufUngebunden(id)),
    attachActiveCall(wert, { schluessel, mandant } = {}) {
      if (schluessel) return attachActiveCallByKey(SCHLUESSEL_ARTEN[schluessel], wert);
      return mandant ? attachActiveCallImMandanten(wert, mandant) : attachActiveCallRow(ACTIVE_CALL_BY_ID_SQL, wert);
    },
    addTranscript: (callId, role, text) => anrufe.transkriptAnhaengen(requireState(), callId, { role, text }),
    purgeTranscript: (callId) => anrufe.transkriptLoeschen(requireState(), callId),
    markAnswered: (callId) => anrufe.markAnswered(requireState(), callId),
    trueUpAnsweredAt: (callId, answeredAtIso) => anrufe.trueUpAnsweredAt(requireState(), callId, answeredAtIso),
    recordAnsweredUnclearReason: (callId, reason) => anrufe.recordAnsweredUnclearReason(requireState(), callId, reason),
    recordElDetectorCounts: (callId, zaehlung) => anrufe.recordElDetectorCounts(requireState(), callId, zaehlung),
    recordBridgedAt: (callId, bridgedAtIso) => anrufe.recordBridgedAt(requireState(), callId, bridgedAtIso),
    endCallRecord: (callId, status = "completed") => loesen(gebunden, callId, anrufe.endCallRecord(requireState(), callId, status)),
    beendeAnrufEinmal: (callId, status, grund) =>
      loesen(gebunden, callId, anrufe.beendeAnrufEinmal(requireState(), callId, { status, grund })),
    setCallEndedAt: (callId, status, endedAtIso) =>
      loesen(gebunden, callId, anrufe.setCallEndedAt(requireState(), callId, status, endedAtIso)),
    markBilled: (callId) => anrufe.markBilled(requireState(), callId),
    recordWebhookAnchors: (callId, anchors) => anrufe.recordWebhookAnchors(requireState(), callId, anchors),
    markInboxEntry: (callId, qualifies) => anrufe.markInboxEntry(requireState(), callId, qualifies),
    async takeInboxEntries(tenantId, options) {
      const { actionItems } = await posteingang.mandantLesen(tenantId);
      const offeneTexte = (callId) =>
        actionItems
          .filter((punkt) => punkt.callId === callId && !punkt.done)
          .reverse()
          .map((punkt) => punkt.text);
      const result = await posteingangAnrufe.abrufen(tenantId, { ...options, offeneTexte, uhr: () => jetztDatum() });
      if (result.marked) save();
      return result;
    },
    recordCallEstimatedCostCents: (callId, input) => anrufe.recordCallEstimatedCostCents(requireState(), callId, input),
    recordCallCostTruingResult: (callId, outcome) => anrufe.recordCallCostTruingResult(requireState(), callId, outcome),
  };
}

const ERGEBNIS_SPALTEN = Object.freeze({
  anbieterErgebnis: Object.freeze([["summary", "summary"], ["objective_achieved", "objectiveAchieved", (wert) => serializeObjective(wert)]]),
  bewertung: Object.freeze([["objective_achieved", "objectiveAchieved", (wert) => serializeObjective(wert)], ["result", "result", (wert) => (wert ? JSON.stringify(wert) : null)]]),
  erfassteFelder: Object.freeze([["appointment_date", "appointmentDate"], ["appointment_time", "appointmentTime"], ["amount", "amount"], ["currency", "currency"]]),
  zeitzone: Object.freeze([
    ["callee_confirmed_timezone", "calleeConfirmedTimezone"],
    ["callee_confirmed_timezone_origin", "calleeConfirmedTimezoneOrigin"],
    ["callee_confirmed_timezone_at", "calleeConfirmedTimezoneAt"],
  ]),
  zusammenfassung: Object.freeze([["summary", "summary"]]),
});

async function ergebnisAufZeile({ requireState, gebunden, anrufZeileAendern, spalten, op, werte, callId }) {
  const kopie = ops.getCall(requireState(), callId);
  const anruf = await anrufZeileAendern({ callId, spalten, anwenden: (bestand, id) => op(bestand, id, ...werte), kopie });
  if (anruf) return kopie ?? anruf;
  const calls = requireState().calls;
  if (kopie && geschriebeneAnrufe.has(kopie) && calls.includes(kopie)) {
    calls.splice(calls.indexOf(kopie), 1);
    gebunden.delete(callId);
  }
  return null;
}

async function kennungAufZeile({ requireState, anrufZeileAendern, feld, op, werte, callId }) {
  const { call, verworfen } = op(requireState(), callId, ...werte);
  if (!werte[0] || verworfen) return call;
  await anrufZeileAendern({ callId, feld, anwenden: (bestand, id) => op(bestand, id, ...werte), kopie: call });
  return call;
}

function anrufBelegMethoden({ requireState, save, gebunden, nummernSichern, runner, anlegenGescheitert, kostenbelege, leseAnrufUngebunden, anrufZeileAendern }) {
  const kennung = { requireState, anrufZeileAendern };
  const ergebnis = { requireState, gebunden, anrufZeileAendern };
  return {
    ...kostenAbschlussMutatoren(ergebnis),
    recordFailureReason: (callId, reason) => kennungAufZeile({ ...kennung, feld: "failureReason", op: ops.recordFailureReason, werte: [reason], callId }),
    recordElevenlabsConversationId: (callId, conversationId) => kennungAufZeile({ ...kennung, feld: "elevenlabsConversationId", op: ops.recordElevenlabsConversationId, werte: [conversationId], callId }),
    recordSipCallId: (callId, sipCallId) => kennungAufZeile({ ...kennung, feld: "sipCallId", op: ops.recordSipCallId, werte: [sipCallId], callId }),
    recordCostProfile: (callId, profil) => kennungAufZeile({ ...kennung, feld: "costProfile", op: ops.recordCostProfile, werte: [profil], callId }),
    recordCallControlId: (callId, callControlId) => kennungAufZeile({ ...kennung, feld: "callControlId", op: ops.recordCallControlId, werte: [callControlId], callId }),
    recordElCallControlId: (callId, callControlId) => kennungAufZeile({ ...kennung, feld: "elCallControlId", op: ops.recordElCallControlId, werte: [callControlId], callId }),
    recordActualSender: (callId, herkunft) => kennungAufZeile({ ...kennung, feld: "actualSender", op: ops.recordActualSender, werte: [herkunft], callId }),
    ...brueckenZustandMutatoren({ requireState, save, runner, anlegenGescheitert, anrufZeileAendern }),
    ...inboundTrunkBelegMutatoren({ requireState, save, nummernSichern }),
    recordCallCostEvidence(eingabe) {
      const state = requireState();
      const buchen = (bestand) => {
        const { evidence, changed } = ops.recordCallCostEvidence(bestand, eingabe);
        return { evidence, schreiben: changed ? kostenbelege.schreiben({ ...evidence }) : null };
      };
      if (ops.getCall(state, eingabe.callId)) {
        const { evidence, schreiben } = buchen(state);
        return schreiben ? schreiben.then(() => evidence) : evidence;
      }
      return leseAnrufUngebunden(eingabe.callId).then(async (call) => {
        const { evidence, schreiben } = buchen({ calls: call ? [call] : [], callCostEvidence: state.callCostEvidence });
        await schreiben;
        return evidence;
      });
    },
    async callCostEvidenceNachladen(callId) {
      const state = requireState();
      const call = await leseAnrufUngebunden(callId).catch((err) => {
        console.error("[pg] kostenbelege fehlgeschlagen:", err.message);
        return null;
      });
      const gelesen = call && (await kostenbelege.nachladen(call.tenantId, callId));
      if (gelesen) belegeUebernehmen(state.callCostEvidence, gelesen);
    },
    callCostEvidence(callId) {
      return ops.callCostEvidence(requireState(), callId);
    },
    recordProviderCallResult: (callId, result) => ergebnisAufZeile({ ...ergebnis, spalten: ERGEBNIS_SPALTEN.anbieterErgebnis, op: ops.recordProviderCallResult, werte: [result], callId }),
    recordCallAssessment: (callId, assessment) => ergebnisAufZeile({ ...ergebnis, spalten: ERGEBNIS_SPALTEN.bewertung, op: ops.recordCallAssessment, werte: [assessment], callId }),
    recordProviderCollectedFields: (callId, fields) => ergebnisAufZeile({ ...ergebnis, spalten: ERGEBNIS_SPALTEN.erfassteFelder, op: ops.recordProviderCollectedFields, werte: [fields], callId }),
    recordCalleeConfirmedTimezone: (callId, confirmed) => ergebnisAufZeile({ ...ergebnis, spalten: ERGEBNIS_SPALTEN.zeitzone, op: ops.recordCalleeConfirmedTimezone, werte: [confirmed], callId }),
    setzeZusammenfassung: (callId, summary) => ergebnisAufZeile({ ...ergebnis, spalten: ERGEBNIS_SPALTEN.zusammenfassung, op: zusammenfassungImBestand, werte: [summary], callId }),
  };
}

const JSON_SPALTE = (wert) => (wert ? JSON.stringify(wert) : null);
const RUECKFRAGE_SPALTEN = Object.freeze({
  rueckfragen: Object.freeze([["consults", "consults", JSON_SPALTE]]),
  antwort: Object.freeze([["consults", "consults", JSON_SPALTE], ["context", "context", JSON_SPALTE]]),
  fakten: Object.freeze([["context", "context", JSON_SPALTE]]),
  gespraechszuege: Object.freeze([["caller_turns", "callerTurns"]]),
  suchprotokoll: Object.freeze([["lookup_log", "lookupLog", JSON_SPALTE]]),
  uebergabeRueckfall: Object.freeze([["el_fallback_at", "elFallbackAt"]]),
  nachlaufBeginn: Object.freeze([["el_nachlauf_started_at", "elNachlaufStartedAt"]]),
});

function rueckfrageAufZeile({ requireState, anrufZeileAendern }, spalten, op) {
  return async (callId, ...werte) => {
    let ergebnis = null;
    await anrufZeileAendern({
      callId,
      spalten,
      kopie: ops.getCall(requireState(), callId),
      anwenden: (bestand, id) => {
        ergebnis = op(bestand, id, ...werte);
        return ergebnis.changed === false ? false : ergebnis;
      },
    });
    return ergebnis ?? op({ calls: [] }, callId, ...werte);
  };
}

function rueckfrageRechercheMethoden({ requireState, anrufe, anrufZeileAendern }) {
  const aufZeile = (spalten, op) => rueckfrageAufZeile({ requireState, anrufZeileAendern }, spalten, op);
  const rueckfragen = RUECKFRAGE_SPALTEN.rueckfragen;
  const emit = aufZeile(rueckfragen, ops.emitConsult);
  const antwort = aufZeile(RUECKFRAGE_SPALTEN.antwort, ops.answerConsult);
  const angekommen = aufZeile(rueckfragen, ops.markConsultAnswerDelivered);
  const askGeliefert = aufZeile(rueckfragen, ops.markConsultAskDelivered);
  const bestaetigt = aufZeile(rueckfragen, ops.ackConsult);
  const abgelaufen = aufZeile(rueckfragen, ops.timeOutStagedConsult);
  const verfallen = aufZeile(rueckfragen, ops.expireOpenConsults);
  const verwaist = aufZeile(rueckfragen, ops.expireOrphanedConsults);
  const weiter = aufZeile(rueckfragen, ops.advanceInCallConsult);
  const zug = aufZeile(RUECKFRAGE_SPALTEN.gespraechszuege, ops.countCallerTurn);
  const fakten = aufZeile(RUECKFRAGE_SPALTEN.fakten, ops.addLookupFacts);
  const suche = aufZeile(RUECKFRAGE_SPALTEN.suchprotokoll, ops.recordCallLookup);
  const sucheAbschliessen = aufZeile(RUECKFRAGE_SPALTEN.suchprotokoll, ops.finishCallLookup);
  return {
    async countCallerTurn(callId) {
      const { call } = await zug(callId);
      return call ? call.callerTurns : 0;
    },
    async emitConsult(callId, questions) {
      return (await emit(callId, questions)).call;
    },
    answerConsult: antwort,
    markConsultAnswerDelivered: angekommen,
    markConsultAskDelivered: askGeliefert,
    ackConsult: bestaetigt,
    timeOutStagedConsult: abgelaufen,
    async expireOpenConsults(callId, eingabe) {
      if (eingabe) return verwaist(callId, eingabe);
      return (await verfallen(callId)).call;
    },
    async pendingConsult(callId, afterEventId) {
      const anruf = await anrufZeileAendern({ callId, spalten: rueckfragen, anwenden: () => false });
      return anruf ? ops.pendingConsult({ calls: [anruf] }, callId, afterEventId) : null;
    },
    async advanceInCallConsult(callId, input) {
      return (await weiter(callId, input)).wait;
    },
    noteConsultPoll: (callId) => anrufe.noteConsultPoll(requireState(), callId),
    async addLookupFacts(callId, facts) {
      return (await fakten(callId, facts)).added;
    },
    countCallLookup: (callId) => anrufe.countCallLookup(requireState(), callId),
    async recordCallLookup(callId, query) {
      return (await suche(callId, query)).seq;
    },
    async finishCallLookup(callId, seq, outcome) {
      return (await sucheAbschliessen(callId, { seq, ...outcome })).changed;
    },
    countNoSpeechTurn: (callId) => anrufe.countNoSpeechTurn(requireState(), callId),
    clearNoSpeechStreak: (callId) => anrufe.clearNoSpeechStreak(requireState(), callId),
    countOutboundCallsSince: (sinceIso, filters = {}) => anrufe.zaehleAusgehend(sinceIso, filters),
    counterpartyMemoryGelesen: (tenantId, e164) => anrufe.gedaechtnis(requireState(), tenantId, e164),
    findTenantByNumber: (e164) => ops.findTenantByNumber(requireState(), e164),
    numberRecordByE164: (e164) => ops.numberRecordByE164(requireState(), e164),
  };
}

function aktionKalenderMethoden({ requireState, save, posteingang, kalender }) {
  return {
    addActionItem: async (callId, text, type = "todo") => posteingang.anlegen(requireState(), callId, { text, type }),
    callActionItems: (callId) => posteingang.lesen(callId),
    callActionItemsGespiegelt: (callId) => ops.callActionItems(requireState(), callId),
    toggleActionItem(id) {
      const state = requireState();
      const item = ops.toggleActionItem(state, id);
      if (!item) return item;
      posteingang.umschalten(item).catch((err) => console.error("[pg] Umschalten des Aktionspunkts fehlgeschlagen:", err.message));
      save();
      return item;
    },

    getCalendar: (tenantId) => kalender.liste(tenantId),
    addCalendarEvent: (event) => kalender.hinzufuegen(event),
    findConflict: (tenantId, startIso, endIso) => kalender.konflikt(tenantId, startIso, endIso),

    tenantContext: (tenantId) => ops.tenantContext(requireState(), "", tenantId),
  };
}

function kostenBudgetMethoden({ requireState, save, runner, kostenvergleich, ttsZaehler, aktiveAnrufe, anrufNummern, anrufSuche }) {
  return {
    numberHasActiveCall: (e164) => anrufNummern.aktivBelegt(e164),
    trackUsage(tenantId, tokens, cfg) {
      const usage = ops.trackUsage(requireState(), tenantId, tokens, cfg, jetztDatum().toISOString());
      save();
      return usage;
    },
    budgetExceeded: (tenantId, cfg) =>
      ops.budgetExceeded(requireState(), tenantId, cfg, jetztDatum().toISOString()),
    liveBudgetExceeded: (tenantId, liveCents, cfg) =>
      ops.liveBudgetExceeded(requireState(), tenantId, liveCents, cfg, jetztDatum().toISOString()),
    activeCallsFor: (tenantId) => aktiveAnrufe.zaehlung(requireState(), tenantId),
    activeCallsForSql: (tenantId) => aktiveAnrufe.fuer(requireState(), tenantId),
    aktiveAnrufeAlle: () => aktiveAnrufe.alle(),
    anderesAnrufMitKonversation: (callId, konversationId) =>
      anrufSuche.anderesMitKonversation(callId, konversationId),
    anrufeDesMandanten: (tenantId, seit) => anrufSuche.anrufeDesMandanten(tenantId, seit),
    reserveExceedsBudget: (tenantId, reserveCents, cfg) =>
      ops.reserveExceedsBudget(requireState(), tenantId, reserveCents, cfg, jetztDatum().toISOString()),
    tenantBudgetSnapshot: (tenantId, cfg) =>
      ops.tenantBudgetSnapshot(requireState(), tenantId, cfg, jetztDatum().toISOString()),
    addVoiceUsageCostCents(tenantId, costCents) {
      const usage = ops.addVoiceUsageCostCents(requireState(), tenantId, costCents, jetztDatum().toISOString());
      save();
      return usage;
    },
    addResearchFeeCostCents(tenantId, costCents) {
      const usage = ops.addResearchFeeCostCents(requireState(), tenantId, costCents, jetztDatum().toISOString());
      save();
      return usage;
    },
    applyCostCorrectionCents(tenantId, input) {
      const result = ops.applyCostCorrectionCents(requireState(), tenantId, input, jetztDatum().toISOString());
      if (result.booked) save();
      return result;
    },
    usageOf: (tenantId) => ops.usageOf(requireState(), tenantId),

    tryReserveOutboundBudget: (tenantId, reserveCents, cfg) =>
      reserveSpiegelVersuchen(requireState(), { tenantId, reserveCents, cfg, nowIso: jetztDatum().toISOString() }),
    async releaseOutboundReserve(call) {
      if (!call?.id || !call.tenantId) return false;
      const cents = await reserveZeileFreigeben(runner, { callId: call.id, tenantId: call.tenantId });
      ops.releaseOutboundReserve(requireState(), call, () => true);
      return cents > 0 && reserveSpiegelFreigeben(requireState(), call.tenantId, cents);
    },
    releaseOutboundReserveCents: (tenantId, cents) => reserveSpiegelFreigeben(requireState(), tenantId, cents),
    reservationOf: (tenantId) => reserveSpiegelOffen(requireState(), tenantId),
    claimPlatformSpendWarning: (cfg, nowIso) =>
      ops.claimPlatformSpendWarning(requireState(), cfg, nowIso),

    recordTtsCharacters: (chars, nowIso) => ttsZaehler.buchenPlattform(chars, config.billing, nowIso),
    platformTtsUsageView: (nowIso) => ttsZaehler.ansicht(config.billing, nowIso),

    recordTenantTtsCharacters(tenantId, chars) {
      const result = ops.recordTenantTtsCharacters(requireState(), tenantId, chars);
      if (result.changed) save();
      return result;
    },

    async recordRelayTtsCharacters(tenantId, chars, nowIso) {
      const tenant = ops.recordTenantTtsCharacters(requireState(), tenantId, chars);
      if (!tenant.changed) return null;
      save();
      return ttsZaehler.buchenRelay(chars, config.billing, nowIso);
    },

    markCostCrossCheckAttempted: (monthKey) => kostenvergleich.markieren(monthKey),

    async costCrossCheckZustand() {
      return { costCrossCheck: { lastCheckedMonthKey: await kostenvergleich.lesen() } };
    },
  };
}

function suspendierungSchreiben(mandant, tenantId, changed) {
  if (changed || mandant.nichtBestaetigt(tenantId, "suspendedAt"))
    return mandant.schreibenPflicht(tenantId, ["suspendedAt"]);
}

function mandantBudgetMethoden({ requireState, save, mandant, tenantBudget, nutzungsereignisse }) {
  return {
    setTenantBudget(tenantId, amounts) {
      const row = ops.setTenantBudget(requireState(), tenantId, amounts);
      save();
      void tenantBudget.schreiben(tenantId, row);
      return row;
    },
    async budgetVorbelegen(tenantId) {
      const state = requireState();
      const eigene = state.tenantBudgets.find((zeile) => zeile.tenantId === tenantId);
      const gelesen = eigene && (await tenantBudget.vorbelegen(tenantId, eigene));
      if (gelesen) ops.setTenantBudget(state, tenantId, gelesen);
    },
    recordUsageEvent(input) {
      const event = ops.recordUsageEvent(requireState(), input);
      void nutzungsereignisse.schreiben([event]);
      return event;
    },
    async nutzungsereignisseNachladen(tenantId, { abIso } = {}) {
      const state = requireState();
      const mandanten = tenantId ? [tenantId] : state.tenants.map((tenant) => tenant.id);
      for (const id of mandanten) {
        const gelesen = await nutzungsereignisse.nachladen(id, abIso);
        if (gelesen) ereignisseUebernehmen(state.usageEvents, gelesen);
      }
    },
    planMinutesExceeded: (tenantId, opts) => ops.planMinutesExceeded(requireState(), tenantId, opts),
    pendingMeterEvents: () => ops.pendingMeterEvents(requireState()),
    markMeterEventsSent(eventIds) {
      const state = requireState();
      const sentCount = ops.markMeterEventsSent(state, eventIds);
      const ids = new Set(eventIds);
      void nutzungsereignisse.schreiben(state.usageEvents.filter((ereignis) => ids.has(ereignis.id)));
      return sentCount;
    },

    setKycLevel(tenantId, level) {
      const tenant = ops.setKycLevel(requireState(), tenantId, level);
      mandant.schreiben(tenantId, ["kycLevel"]);
      return tenant;
    },
    kycReached: (tenantId, minLevel) => ops.kycReached(requireState(), tenantId, minLevel),

    tenantActiveSubscriber: (tenantId, minLevel) =>
      ops.tenantActiveSubscriber(requireState(), tenantId, minLevel),
    tenantInactive: (tenantId) => ops.tenantInactive(requireState(), tenantId),

    setSuspendedAtIfAbsent(tenantId) {
      const { changed } = ops.setSuspendedAtIfAbsent(requireState(), tenantId, jetztDatum().toISOString());
      return suspendierungSchreiben(mandant, tenantId, changed);
    },
    clearSuspendedAt(tenantId) {
      const { changed } = ops.clearSuspendedAt(requireState(), tenantId);
      return suspendierungSchreiben(mandant, tenantId, changed);
    },

    stampBudgetPeriod(tenantId, periodStartIso) {
      const { changed } = ops.stampBudgetPeriod(requireState(), tenantId, periodStartIso);
      if (changed) save();
      return changed;
    },
    tenantSuspendedAt: (tenantId) => ops.tenantSuspendedAt(requireState(), tenantId),
  };
}

const ABO_SCHLUESSEL = Object.entries(ops.SUBSCRIPTION_PATCH_FIELDS);

const STRIPE_SCHLUESSEL = [
  ["customerId", "stripeCustomerId"],
  ["paymentMethodId", "stripePaymentMethodId"],
  ["paymentMethodType", "stripePaymentMethodType"],
];

const AUFRAEUMEN_SCHLUESSEL = [
  ["numberReleasePending", "numberReleasePending"],
  ["workosDeletePending", "workosDeletePending"],
];

const KUENDIGUNGSMAIL_SCHLUESSEL = [
  ["pending", "cancellationMailPending"],
  ["receivedAt", "cancellationMailReceivedAt"],
];

function aboAbrechnungMethoden({ requireState, save, mandant, tenantBudget }) {
  return {
    setTenantStripe(tenantId, patch = {}) {
      const tenant = ops.setTenantStripe(requireState(), tenantId, patch);
      const schluessel = STRIPE_SCHLUESSEL.filter(([feld]) => patch[feld] !== undefined);
      if (schluessel.length > 0) mandant.schreiben(tenantId, schluessel.map(([, key]) => key));
      return tenant;
    },
    tenantStripe: (tenantId) => ops.tenantStripe(requireState(), tenantId),

    setTenantSubscription(tenantId, patch) {
      const tenant = ops.setTenantSubscription(requireState(), tenantId, patch);
      const abgeleitet = ops.deriveTenantBudgetFromPlan(requireState(), tenantId, config.billing);
      save();
      if (abgeleitet) void tenantBudget.schreiben(tenantId, abgeleitet);
      const schluessel = ABO_SCHLUESSEL.filter(([feld]) => patch[feld] !== undefined);
      if (schluessel.length > 0) mandant.schreiben(tenantId, schluessel.map(([, key]) => key));
      return tenant;
    },
    tenantSubscription: (tenantId) => ops.tenantSubscription(requireState(), tenantId),
    findTenantBySubscription: (subscriptionId) =>
      ops.findTenantBySubscription(requireState(), subscriptionId),

    findTenantByCustomer: (customerId) => ops.findTenantByCustomer(requireState(), customerId),
    tenantExists: (tenantId) => ops.tenantExists(requireState(), tenantId),
    setBillingHold(tenantId, patch) {
      ops.setBillingHold(requireState(), tenantId, patch);
      return mandant.schreibenPflicht(tenantId, ["billingHold", "billingHoldDueAt"]);
    },
    clearBillingHold(tenantId) {
      ops.clearBillingHold(requireState(), tenantId);
      return mandant.schreibenPflicht(tenantId, ["billingHold", "billingHoldDueAt"]);
    },
    billingHoldActive: (tenantId) =>
      ops.billingHoldActive(requireState(), tenantId, jetztDatum().toISOString()),

    setContractEndCleanupPending(tenantId, patch) {
      const tenant = ops.setContractEndCleanupPending(requireState(), tenantId, patch);
      save();
      const schluessel = AUFRAEUMEN_SCHLUESSEL.filter(([feld]) => patch?.[feld] !== undefined);
      if (schluessel.length > 0) mandant.schreiben(tenantId, schluessel.map(([, key]) => key));
      return tenant;
    },
    contractEndCleanupPending: (tenantId) =>
      ops.contractEndCleanupPending(requireState(), tenantId),
    tenantsPendingContractEndCleanup: () =>
      ops.tenantsPendingContractEndCleanup(requireState()),
    tenantIdpSubject: (tenantId) => ops.tenantIdpSubject(requireState(), tenantId),

    setCancellationMailPending(tenantId, patch) {
      const tenant = ops.setCancellationMailPending(requireState(), tenantId, patch);
      save();
      const schluessel = KUENDIGUNGSMAIL_SCHLUESSEL.filter(([feld]) => patch?.[feld] !== undefined);
      if (schluessel.length > 0) mandant.schreiben(tenantId, schluessel.map(([, key]) => key));
      return tenant;
    },
    cancellationMailPending: (tenantId) =>
      ops.cancellationMailPending(requireState(), tenantId),
    tenantsPendingCancellationMail: () =>
      ops.tenantsPendingCancellationMail(requireState()),
  };
}

const GEO_SCHLUESSEL = [
  ["country", "country"],
  ["timezone", "timezone"],
];

function mandantEinstellungenMethoden({ requireState, save, nummernSichern, posteingang, mandant }) {
  return {
    stammdatenSchreiben: (tenantId, schluessel) => mandant.schreiben(tenantId, schluessel),

    setPrivateNumber(tenantId, raw) {
      const tenant = ops.setPrivateNumber(requireState(), tenantId, raw);
      save();
      mandant.schreiben(tenantId, ["privateNumber"]);
      return tenant;
    },
    tenantPrivateNumber: (tenantId) => ops.tenantPrivateNumber(requireState(), tenantId),
    tenantPrivateNumberLesen: (tenantId) => mandant.privateNumberLesen(tenantId),

    setTenantGeo(tenantId, patch) {
      const tenant = ops.setTenantGeo(requireState(), tenantId, patch);
      save();
      const schluessel = GEO_SCHLUESSEL.filter(([feld]) => patch[feld] !== undefined);
      if (schluessel.length > 0) mandant.schreiben(tenantId, schluessel.map(([, key]) => key));
      return tenant;
    },
    tenantGeo: (tenantId) => ops.tenantGeo(requireState(), tenantId),
    tenantTimezone: (tenantId) => ops.tenantTimezone(requireState(), tenantId),

    setNewsletterConsent(tenantId, consent) {
      const tenant = ops.setNewsletterConsent(requireState(), tenantId, consent);
      save();
      mandant.schreiben(tenantId, ["newsletterConsent", "newsletterConsentAt"]);
      return tenant;
    },
    tenantNewsletterConsent: (tenantId) => ops.tenantNewsletterConsent(requireState(), tenantId),

    async widerrufBeginnErfassen(tenantId, eingabe) {
      const ergebnis = ops.widerrufBeginnErfassen(requireState(), tenantId, eingabe);
      if (!ergebnis.neu && !mandant.nichtBestaetigt(tenantId, "widerrufBeginnAt")) return ergebnis;
      save();
      await mandant.schreibenPflicht(tenantId, ["widerrufBeginnAt", "widerrufBeginnVersion"]);
      return ergebnis;
    },
    tenantWiderrufBeginn: (tenantId) => ops.tenantWiderrufBeginn(requireState(), tenantId),
    tenantAboBestaetigung: (tenantId) => ops.tenantAboBestaetigung(requireState(), tenantId),
    async aboBestaetigungMarkieren(tenantId, subscriptionId) {
      ops.aboBestaetigungMarkieren(requireState(), tenantId, subscriptionId);
      save();
      await mandant.schreibenPflicht(tenantId, ["widerrufBestaetigtAbo"]);
    },

    tenantNewsletterRecipients: (tenantId) => ops.tenantNewsletterRecipients(requireState(), tenantId),
    confirmedNewsletterRecipients: (tenantId) =>
      ops.confirmedNewsletterRecipients(requireState(), tenantId),
    dailyNewsletterConfirmMailCount: (tenantId, sinceIso) =>
      ops.dailyNewsletterConfirmMailCount(requireState(), tenantId, sinceIso),
    addNewsletterRecipient(tenantId, recipientInput) {
      const recipient = ops.addNewsletterRecipient(requireState(), tenantId, recipientInput);
      save();
      mandant.listeAendern(tenantId, empfaengerAnhaengen(recipient, recipient.createdAt));
      return recipient;
    },
    removeNewsletterRecipient(tenantId, email) {
      const changed = ops.removeNewsletterRecipient(requireState(), tenantId, email);
      if (!changed) return changed;
      save();
      mandant.listeAendern(tenantId, empfaengerEntfernen(email));
      return changed;
    },
    confirmNewsletterRecipientByToken(tokenHash, nowIso) {
      const result = ops.confirmNewsletterRecipientByToken(requireState(), tokenHash, nowIso);
      if (!result) return result;
      save();
      mandant.listeAendern(result.tenantId, empfaengerBestaetigen(tokenHash, nowIso));
      return result;
    },
    unsubscribeNewsletterRecipientByToken(token) {
      const result = ops.unsubscribeNewsletterRecipientByToken(requireState(), token);
      if (!result) return result;
      save();
      mandant.listeAendern(result.tenantId, empfaengerAbmelden(token));
      return result;
    },
    newsletterAbgleichen: (filter) => mandant.listenAbgleichen(filter),

    addNotification(title, body, callId) {
      const state = requireState();
      if (callId) return posteingang.benachrichtigen(state, { title, body, callId });
      ops.addNotification(state, title, body, callId);
      save();
    },

    async seedBootstrapNumber(e164, tenantId, provider) {
      ops.seedBootstrapNumber(requireState(), e164, tenantId, provider);
      save();
      await nummernSichern(tenantId);
    },

    async bootstrapTenant(e164, tenantId, provider) {
      ops.bootstrapTenant(requireState(), e164, tenantId, provider);
      save();
      await nummernSichern(tenantId);
    },
  };
}

function verwaltungMethoden({ requireState, save, gebunden, eigene, runner, einstellungen, profil, anrufe, anrufExport, posteingang, mandant, anleger }) {
  return {
    offeneSprachminuten: macheOffeneSprachminutenSql({ runner, zeileZuAnruf: (zeile) => rowToCall(zeile, new Map(), new Map()) }),
    async pruneOldData(
      days = config.privacy.retentionDays,
      diagnosticDays = config.privacy.diagnosticRetentionDays,
      evidenceDays = config.privacy.evidenceRetentionDays,
    ) {
      const fristen = {
        retentionDays: days,
        diagnosticRetentionDays: diagnosticDays,
        evidenceRetentionDays: evidenceDays,
      };
      const state = requireState();
      const ausDatenbank = await anrufe.aufbewahren(fristen);
      const removed = { ...ops.pruneOldData(state, fristen), ...ausDatenbank };
      entbindeEntfernte([gebunden, eigene], state);
      if (ops.hasPrunedSomething(removed)) save();
      return removed;
    },

    async eraseTenantData(tenantId) {
      const state = requireState();
      const geloescht = await anrufe.mandantLoeschen(tenantId);
      const removed = { ...ops.eraseTenantData(state, tenantId), ...geloescht };
      entbindeEntfernte([gebunden, eigene], state);
      if (removed.calls || removed.actionItems || removed.notifications || removed.privateNumber) save();
      mandant.schreiben(tenantId, ["privateNumber"]);
      return removed;
    },
    exportTenantData: (tenantId) => ops.exportTenantData(requireState(), tenantId),
    zaehleAnrufeSeit: (tenantId, seitIso) => anrufExport.zaehleSeit(tenantId, seitIso),
    async exportTenantDataGelesen(tenantId, { anrufe, bericht } = {}) {
      if (bericht) return { calls: await anrufExport.berichte() };
      const gelesen = anrufe ? await anrufExport.neueste(tenantId, anrufe) : await anrufExport.lies(tenantId);
      const { actionItems, notifications } = await posteingang.mandantLesen(tenantId);
      const callIds = new Set(gelesen.map((call) => call.id));
      const auszug = ops.exportTenantData(requireState(), tenantId, gelesen);
      return {
        ...auszug,
        actionItems: actionItems.filter((punkt) => callIds.has(punkt.callId)),
        notifications: notifications.filter((meldung) => callIds.has(meldung.callId)),
      };
    },

    updateSettings(tenantId, patch) {
      const state = requireState();
      const vorher = { ...ops.settingsFor(state, tenantId) };
      const result = ops.updateSettings(state, tenantId, patch);
      const ohneStand = einstellungen.abschaltungenOhneStand(tenantId, patch);
      result.changed.push(...ohneStand.filter((schluessel) => !result.changed.includes(schluessel)));
      if (result.changed.length) {
        const geschrieben = einstellungen.schreiben(tenantId, { schluessel: result.changed, vorher });
        Object.defineProperty(result, "geschrieben", { value: geschrieben });
      }
      return result;
    },

    resolveProfile: (tenantId) => ops.resolveProfile(requireState(), tenantId),
    resolveTenant: (idpSubject) => ops.resolveTenant(requireState(), idpSubject),
    bindSubToTenant: (sub, tenantId) => ops.bindSubToTenant(requireState(), sub, tenantId),

    ensureTenant: (tenantId) => ensureTenantLaden({ requireState, runner, anleger }, tenantId),
    listProfiles: () => ops.listProfiles(requireState()),
    setProfile(tenantId, patch) {
      const result = ops.setProfile(requireState(), tenantId, patch);
      profil.schreiben(tenantId, Object.fromEntries(result.changed.map((key) => [key, result.profile[key]])));
      return result;
    },
    deleteProfile(tenantId) {
      const ok = ops.deleteProfile(requireState(), tenantId);
      if (ok) profil.loeschen(tenantId);
      return ok;
    },
  };
}

async function aufbauen(client, prepareSchema, beiGeladen) {
  await setTenant(client, BOOTSTRAP_TENANT_ID);
  await prepareSchema(client, BOOTSTRAP_TENANT_ID);
  const state = await hydrate(client);
  beiGeladen(state.tenants.map((tenant) => tenant.id));
  if (ops.seedBootstrapIdpSubject(state, config.auth.ownerIdpSubject, BOOTSTRAP_TENANT_ID))
    await sperreSchreiben(client, BOOTSTRAP_TENANT_ID, {
      idpSubject: ops.findTenant(state, BOOTSTRAP_TENANT_ID).idpSubject,
    });
  if (ops.seedBootstrapKyc(state, BOOTSTRAP_TENANT_ID))
    await sperreSchreiben(client, BOOTSTRAP_TENANT_ID, { kycLevel: KYC_LEVEL.ID_VERIFIED });
  for (const tenantId of backfillGreetingNotices(state)) {
    await setTenant(client, tenantId);
    await einstellungenSchreiben(client, tenantId, {
      settings: ops.settingsFor(state, tenantId),
      schluessel: ["greeting"],
    });
  }
  await setTenant(client, BOOTSTRAP_TENANT_ID);
  return state;
}

async function setTenant(client, tenantId) {
  await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
}

async function hydrateTenant(client, state, tenantId) {
  await setTenant(client, tenantId);
  await hydrateTenantInto(client, state, tenantId);
}

async function hydrate(client) {
  const state = ops.makeDefaultState();
  state.tenants = await hydrateTenants(client);
  for (const tenant of state.tenants) {
    await hydrateTenant(client, state, tenant.id);
  }
  state.profiles = await hydrateProfiles(client);
  state.anrufpause = await hydrateAnrufpause(client);
  state.outageAlerts = await hydrateOutageAlerts(client);
  await hydrateSubIndex(client, state);
  return state;
}

async function hydrateProfiles(client) {
  const rows = (await client.query(`SELECT tenant_id, data FROM profile`)).rows;
  return Object.fromEntries(rows.map((r) => [r.tenant_id, r.data]));
}

async function hydrateAnrufpause(client) {
  const { rows } = await client.query(`SELECT an FROM platform_anrufpause WHERE id = 1`);
  return rows[0]?.an === true;
}

async function hydrateOutageAlerts(client) {
  const rows = (
    await client.query(
      `SELECT id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at,
              delivered_channels, closed_at
         FROM outage_alert ORDER BY first_seen_at`,
    )
  ).rows;
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    firstSeenAt: row.first_seen_at instanceof Date ? row.first_seen_at.toISOString() : row.first_seen_at,
    lastSeenAt: row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : row.last_seen_at,
    lastAttemptAt: row.last_attempt_at instanceof Date ? row.last_attempt_at.toISOString() : (row.last_attempt_at ?? null),
    reportedAt: row.reported_at instanceof Date ? row.reported_at.toISOString() : (row.reported_at ?? null),
    deliveredChannels: row.delivered_channels,
    closedAt: row.closed_at instanceof Date ? row.closed_at.toISOString() : (row.closed_at ?? null),
  }));
}

async function hydrateSubIndex(client, state) {
  const rows = (await client.query(`SELECT sub, tenant_id FROM account`)).rows;
  for (const r of rows) ops.bindSubToTenant(state, r.sub, r.tenant_id);
}

const TENANT_COLUMNS =
  "id, status, owner_name, first_name, idp_subject, kyc_level, stripe_customer_id, " +
  "stripe_payment_method_id, stripe_payment_method_type, stripe_subscription_id, stripe_plan_slug, " +
  "stripe_current_period_end, stripe_current_period_start, stripe_number_setup_fee_exempt, " +
  "country, timezone, private_number, number_provision_skip_reason, number_provision_skip_at, " +
  "suspended_at, stripe_activation_pending, stripe_billing_hold, stripe_billing_hold_due_at, " +
  "stripe_period_credit_revoked, stripe_cancel_at_period_end, " +
  "number_release_pending, workos_delete_pending, " +
  "cancellation_mail_pending, cancellation_mail_received_at, " +
  "newsletter_consent, newsletter_consent_at, " +
  "widerruf_beginn_at, widerruf_beginn_version, widerruf_bestaetigt_abo, " +
  "newsletter_recipients, newsletter_confirm_mail_log";

function rowToTenant(r) {
  const tenant = { id: r.id, status: r.status };
  if (r.owner_name != null) tenant.ownerName = r.owner_name;
  if (r.first_name != null) tenant.firstName = r.first_name;
  if (r.idp_subject != null) tenant.idpSubject = r.idp_subject;
  if (r.kyc_level != null) tenant.kycLevel = r.kyc_level;
  if (r.stripe_customer_id != null) tenant.stripeCustomerId = r.stripe_customer_id;
  if (r.stripe_payment_method_id != null) tenant.stripePaymentMethodId = r.stripe_payment_method_id;
  if (r.stripe_payment_method_type != null)
    tenant.stripePaymentMethodType = r.stripe_payment_method_type;
  if (r.stripe_subscription_id != null) tenant.stripeSubscriptionId = r.stripe_subscription_id;
  if (r.stripe_plan_slug != null) tenant.stripePlanSlug = r.stripe_plan_slug;
  if (r.stripe_current_period_end != null)
    tenant.stripeCurrentPeriodEnd = Number(r.stripe_current_period_end);
  if (r.stripe_current_period_start != null)
    tenant.stripeCurrentPeriodStart = Number(r.stripe_current_period_start);
  if (r.stripe_number_setup_fee_exempt != null)
    tenant.stripeNumberSetupFeeExempt = r.stripe_number_setup_fee_exempt;
  if (r.country != null) tenant.country = r.country;
  if (r.timezone != null) tenant.timezone = r.timezone;
  if (r.private_number != null) tenant.privateNumber = r.private_number;
  if (r.number_provision_skip_reason != null)
    tenant.numberProvisionSkipReason = r.number_provision_skip_reason;
  if (r.number_provision_skip_at != null) tenant.numberProvisionSkipAt = r.number_provision_skip_at;
  if (r.suspended_at != null) tenant.suspendedAt = r.suspended_at;
  if (r.stripe_activation_pending != null) tenant.stripeActivationPending = r.stripe_activation_pending;
  if (r.stripe_billing_hold != null) tenant.billingHold = r.stripe_billing_hold;
  if (r.stripe_billing_hold_due_at != null) tenant.billingHoldDueAt = r.stripe_billing_hold_due_at;
  if (r.stripe_period_credit_revoked != null)
    tenant.stripePeriodCreditRevoked = r.stripe_period_credit_revoked;
  if (r.stripe_cancel_at_period_end != null)
    tenant.stripeCancelAtPeriodEnd = r.stripe_cancel_at_period_end;
  if (r.number_release_pending != null) tenant.numberReleasePending = r.number_release_pending;
  if (r.workos_delete_pending != null) tenant.workosDeletePending = r.workos_delete_pending;
  if (r.cancellation_mail_pending != null) tenant.cancellationMailPending = r.cancellation_mail_pending;
  if (r.cancellation_mail_received_at != null)
    tenant.cancellationMailReceivedAt = r.cancellation_mail_received_at;
  if (r.newsletter_consent != null) tenant.newsletterConsent = r.newsletter_consent;
  if (r.newsletter_consent_at != null) tenant.newsletterConsentAt = r.newsletter_consent_at;
  if (r.widerruf_beginn_at != null) tenant.widerrufBeginnAt = r.widerruf_beginn_at;
  if (r.widerruf_beginn_version != null) tenant.widerrufBeginnVersion = r.widerruf_beginn_version;
  if (r.widerruf_bestaetigt_abo != null) tenant.widerrufBestaetigtAbo = r.widerruf_bestaetigt_abo;
  if (r.newsletter_recipients != null) tenant.newsletterRecipients = r.newsletter_recipients;
  if (r.newsletter_confirm_mail_log != null)
    tenant.newsletterConfirmMailLog = r.newsletter_confirm_mail_log;
  return tenant;
}

async function hydrateTenants(client) {
  const rows = (await client.query(`SELECT ${TENANT_COLUMNS} FROM tenant`)).rows;
  return rows.map(rowToTenant);
}

async function loadTenantRows(client, tenantId) {
  const settingsRows = (
    await client.query(`SELECT * FROM settings WHERE tenant_id = $1`, [tenantId])
  ).rows;
  const itemRows = (
    await client.query(`SELECT * FROM action_item WHERE tenant_id = $1 ORDER BY seq DESC`, [
      tenantId,
    ])
  ).rows;
  const usageRows = (await client.query(`SELECT * FROM usage WHERE tenant_id = $1`, [tenantId]))
    .rows;
  const notifRows = (
    await client.query(`SELECT * FROM notification WHERE tenant_id = $1 ORDER BY seq DESC`, [
      tenantId,
    ])
  ).rows;
  const numberRows = (
    await client.query(
      `SELECT id, e164, tenant_id, provider, status, provider_number_id, payment_intent_id, country, monthly_cost_cents, provider_agent_phone_number_id, el_inbound_trunk_belegt_at, el_inbound_trunk_zugang_fp FROM number WHERE tenant_id = $1`,
      [tenantId],
    )
  ).rows;
  const jobRows = (
    await client.query(
      `SELECT id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error, created_at
       FROM provisioning_job WHERE tenant_id = $1`,
      [tenantId],
    )
  ).rows;
  const budgetRows = (
    await client.query(
      `SELECT tenant_id, budget_cents, hard_cap_cents FROM tenant_budget WHERE tenant_id = $1`,
      [tenantId],
    )
  ).rows;
  const ueRows = (
    await client.query(
      `SELECT id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents, occurred_at, stripe_meter_sent
       FROM usage_event WHERE tenant_id = $1 ORDER BY id ASC`,
      [tenantId],
    )
  ).rows;
  return {
    settingsRows,
    itemRows,
    usageRows,
    notifRows,
    numberRows,
    jobRows,
    budgetRows,
    ueRows,
  };
}

async function pruefeAnrufZustaende(client, tenantId) {
  const unbekannt = (
    await client.query(`SELECT id, status FROM call WHERE tenant_id = $1 AND status <> ALL($2) LIMIT 1`, [
      tenantId,
      [...ANRUF_ZUSTAENDE],
    ])
  ).rows;
  unbekannt.forEach(pruefeAnrufZustand);
}

async function hydrateTenantInto(client, state, tenantId) {
  const rows = await loadTenantRows(client, tenantId);
  await pruefeAnrufZustaende(client, tenantId);
  if (rows.settingsRows.length) {
    Object.assign(state.settings, { [tenantId]: rowToSettings(rows.settingsRows[0]) });
  }
  if (rows.usageRows.length) {
    Object.assign(state.usage, { [tenantId]: rowToUsage(rows.usageRows[0], tenantId) });
  }
  nutzungGeladen(state, tenantId, state.usage[tenantId] ?? emptyUsage());
  state.actionItems.push(...rows.itemRows.map(rowToActionItem));
  state.notifications.push(...rows.notifRows.map(rowToNotification));
  state.numbers.push(...rows.numberRows.map(rowToNumber));
  state.provisioningJobs.push(...rows.jobRows.map(rowToProvisioningJob));
  state.tenantBudgets.push(...rows.budgetRows.map(rowToTenantBudget));
  state.usageEvents.push(...rows.ueRows.map(zeileZuNutzungsereignis));
  state.callCostEvidence.push(...(await kostenbelegeLesen(client, tenantId)));
}

function zeilenZuAnrufen(callRows, segRows, itemRows) {
  const segmentsByCall = groupTranscripts(segRows);
  const itemIdsByCall = groupActionItemIds(itemRows);
  return callRows.map((zeile) => rowToCall(zeile, segmentsByCall, itemIdsByCall));
}

function groupTranscripts(segRows) {
  const byCall = new Map();
  for (const r of segRows) {
    if (!byCall.has(r.call_id)) byCall.set(r.call_id, []);
    byCall.get(r.call_id).push({ role: r.role, text: r.text, at: r.at });
  }
  return byCall;
}

function groupActionItemIds(itemRows) {
  const byCall = new Map();
  for (let i = itemRows.length - 1; i >= 0; i--) {
    const r = itemRows[i];
    if (r.call_id == null) continue;
    if (!byCall.has(r.call_id)) byCall.set(r.call_id, []);
    byCall.get(r.call_id).push(r.id);
  }
  return byCall;
}

function hydratedMicroCents(raw) {
  return raw === null || raw === undefined ? null : Number(raw);
}

function absenderWahrheitFelder(r) {
  return {
    fromActualE164: r.from_actual_e164 ?? null,
    fromSource: r.from_source ?? null,
  };
}
function absenderWahrheitWerte(call) {
  return [call.fromActualE164 ?? null, call.fromSource ?? null];
}

function elDetektorFelder(zeile) {
  return { elDetectorCounts: zeile.el_detector_counts ?? null };
}
function elDetektorWerte(call) {
  return [call.elDetectorCounts ? JSON.stringify(call.elDetectorCounts) : null];
}

const ABGLEICH_SPALTEN = Object.freeze([
  ["cost_trued_at", "costTruedAt"],
  ["cost_trued_source", "costTruedSource"],
  ["actual_cost_micro_cents", "actualCostMicroCents"],
  ["cost_truing_attempts", "costTruingAttempts"],
]);

const wennGeaendert = (op) => (bestand, callId, ...werte) => op(bestand, callId, ...werte).changed;

function kostenAbschlussMutatoren(ergebnis) {
  const abgleich = (op, werte, callId) => ergebnisAufZeile({ ...ergebnis, spalten: ABGLEICH_SPALTEN, op: wennGeaendert(op), werte, callId });
  return {
    schliesseKostenAbgleich: (callId, eingabe) => abgleich(ops.schliesseKostenAbgleich, [eingabe], callId),
    oeffneKostenAbgleichErneut: (callId) => abgleich(ops.oeffneKostenAbgleichErneut, [], callId),
  };
}

function isoZeitpunktOderNull(wert) {
  return wert instanceof Date ? wert.toISOString() : (wert ?? null);
}
function brueckenZustandFelder(zeile) {
  return {
    elBoundAt: isoZeitpunktOderNull(zeile.el_bound_at),
    elFallbackAt: isoZeitpunktOderNull(zeile.el_fallback_at),
    elNachlaufStartedAt: isoZeitpunktOderNull(zeile.el_nachlauf_started_at),
  };
}
function brueckenZustandWerte(call) {
  return [call.elBoundAt ?? null, call.elFallbackAt ?? null, call.elNachlaufStartedAt ?? null];
}
function brueckenKennungFelder(zeile) {
  return {
    bridgedAt: isoZeitpunktOderNull(zeile.bridged_at),
    elCallControlId: zeile.el_call_control_id ?? null,
  };
}
function brueckenKennungWerte(call) {
  return [call.bridgedAt ?? null, call.elCallControlId ?? null];
}
function inboundTrunkBelegFelder(zeile) {
  const belegtAt = isoZeitpunktOderNull(zeile.el_inbound_trunk_belegt_at);
  if (belegtAt === null) return {};
  return { elInboundTrunkBelegtAt: belegtAt, elInboundTrunkZugangFp: zeile.el_inbound_trunk_zugang_fp ?? null };
}
const KONVERSATION_SPEICHERN_SQL = `WITH vorher AS (SELECT elevenlabs_conversation_id AS id, el_bound_at AS bound_at FROM call WHERE tenant_id = $1 AND id = $2),
  neu AS (UPDATE call SET elevenlabs_conversation_id = $3, el_bound_at = COALESCE(el_bound_at, $4) WHERE tenant_id = $1 AND id = $2 AND status = 'active' AND (elevenlabs_conversation_id IS NULL OR elevenlabs_conversation_id = $3) RETURNING 1)
  SELECT (SELECT count(*) FROM neu)::int AS geschrieben, vorher.id, vorher.bound_at FROM vorher`;
const NICHT_GESCHRIEBEN = "nicht-geschrieben";
async function konversationsIdSchreiben(runner, call) {
  return runner.withClient(async (client) => {
    await setTenant(client, call.tenantId);
    try {
      const { rows } = await client.query(KONVERSATION_SPEICHERN_SQL, [call.tenantId, call.id, call.elevenlabsConversationId, call.elBoundAt]);
      const gehalten = rows[0];
      if (gehalten?.geschrieben === 1) return true;
      if (!gehalten) return null;
      if (!gehalten.id || gehalten.id === call.elevenlabsConversationId) return NICHT_GESCHRIEBEN;
      return { conversationId: gehalten.id, boundAt: gehalten.bound_at };
    } finally {
      await setTenant(client, BOOTSTRAP_TENANT_ID);
    }
  });
}
function bindungErstNachBestaetigung({ call, alt, runner, save, anlegenGescheitert }) {
  const neu = { elevenlabsConversationId: call.elevenlabsConversationId, elBoundAt: call.elBoundAt };
  Object.assign(call, alt);
  const uebernehmen = () => Object.assign(call, neu);
  return konversationsIdSchreiben(runner, { ...neu, tenantId: call.tenantId, id: call.id }).then(
    (gehalten) => {
      if (gehalten === true) {
        uebernehmen();
        return true;
      }
      if (gehalten === null || gehalten === NICHT_GESCHRIEBEN) {
        if (gehalten === null && !anlegenGescheitert.has(call.id)) uebernehmen();
        save();
        return true;
      }
      ops.uebernehmeGehalteneBindung(call, gehalten);
      return false;
    },
    (fehler) => {
      throw fehler;
    },
  );
}
function brueckenZustandMutatoren({ requireState, save, runner, anlegenGescheitert, anrufZeileAendern }) {
  const markiere = (spalten, op) => async (callId, nowIso) => {
    let ergebnis = null;
    await anrufZeileAendern({
      callId,
      spalten,
      kopie: ops.getCall(requireState(), callId),
      anwenden: (bestand, id) => {
        ergebnis = op(bestand, id, nowIso);
        return ergebnis;
      },
    });
    return ergebnis ?? op({ calls: [] }, callId, nowIso);
  };
  const rueckfall = markiere(RUECKFRAGE_SPALTEN.uebergabeRueckfall, ops.markInboundElFallback);
  const nachlauf = markiere(RUECKFRAGE_SPALTEN.nachlaufBeginn, ops.markInboundElNachlaufStarted);
  return {
    bindInboundElConversation(callId, bindung) {
      const vorhanden = ops.getCall(requireState(), callId);
      const alt = { elevenlabsConversationId: vorhanden?.elevenlabsConversationId, elBoundAt: vorhanden?.elBoundAt };
      const ergebnis = ops.bindInboundElConversation(requireState(), callId, bindung);
      if (!ergebnis.changed) return ergebnis;
      return { ...ergebnis, dauerhaft: bindungErstNachBestaetigung({ call: ergebnis.call, alt, runner, save, anlegenGescheitert }) };
    },
    markInboundElFallback: rueckfall,
    markInboundElNachlaufStarted: nachlauf,
  };
}
function mitSichernBeiAenderung(save, nummernSichern) {
  return (ergebnis) => {
    if (!ergebnis.changed) return ergebnis;
    save();
    const geschrieben = nummernSichern(ergebnis.number.tenantId);
    geschrieben.catch(() => {});
    return { ...ergebnis, geschrieben };
  };
}
function inboundTrunkBelegMutatoren({ requireState, save, nummernSichern }) {
  const speichereBeiAenderung = mitSichernBeiAenderung(save, nummernSichern);
  return {
    markNumberElInboundTrunkBelegt(numberId, beleg) {
      return speichereBeiAenderung(ops.markNumberElInboundTrunkBelegt(requireState(), numberId, beleg));
    },
    clearNumberElInboundTrunkBeleg(numberId) {
      return speichereBeiAenderung(ops.clearNumberElInboundTrunkBeleg(requireState(), numberId));
    },
  };
}

function anrufStammFelder(zeile) {
  return {
    id: zeile.id,
    tenantId: zeile.tenant_id,
    streamToken: zeile.stream_token,
    twilioSid: zeile.twilio_sid,
    direction: zeile.direction,
    from: zeile.from_e164,
    to: zeile.to_e164,
    goal: zeile.goal,
    openingLine: zeile.opening_line ?? null,
    openingLineSha256: zeile.opening_line_sha256 ?? null,
    briefing: zeile.briefing,
    constraints: zeile.constraints,
    context: zeile.context ?? null,
    mandate: zeile.mandate ?? null,
    callerName: zeile.caller_name,
    language: zeile.language,
    languageExplicit: zeile.language_explicit === true,
    maxDurationS: zeile.max_duration_s,
    requestedBy: zeile.requested_by,
    provider: zeile.provider,
    status: zeile.status,
  };
}

function anrufVerlaufFelder(zeile) {
  return {
    startedAt: zeile.started_at,
    answeredAt: zeile.answered_at,
    answeredUnclearReason: zeile.answered_unclear_reason ?? null,
    appointmentDate: zeile.appointment_date ?? null,
    appointmentTime: zeile.appointment_time ?? null,
    amount: zeile.amount ?? null,
    currency: zeile.currency ?? null,
    calleeConfirmedTimezone: zeile.callee_confirmed_timezone ?? null,
    calleeConfirmedTimezoneOrigin: zeile.callee_confirmed_timezone_origin ?? null,
    calleeConfirmedTimezoneAt: zeile.callee_confirmed_timezone_at ?? null,
  };
}

function anrufAbschlussFelder(zeile) {
  return {
    summary: zeile.summary,
    objectiveAchieved: deserializeObjective(zeile.objective_achieved),
    failureReason: zeile.failure_reason ?? null,
    billedAt: zeile.billed_at ?? null,
    callControlId: zeile.call_control_id ?? null,
    assistantId: zeile.assistant_id ?? null,
    diagnostic: zeile.diagnostic === true,
    calleeIsOwner: zeile.callee_is_owner === true,
    callerIsOwner: zeile.caller_is_owner === true,
    inboxEntryAt: zeile.inbox_entry_at ?? null,
    inboxSeenAt: zeile.inbox_seen_at ?? null,
  };
}

function anrufKostenFelder(zeile) {
  return {
    estimatedCostCents: zeile.estimated_cost_cents ?? null,
    estimatedCostSpendMonthKey: zeile.estimated_cost_spend_month_key ?? null,
    estimatedCostPeriodKey: zeile.estimated_cost_period_key ?? null,
    actualCostMicroCents: hydratedMicroCents(zeile.actual_cost_micro_cents),
    costTruedAt: zeile.cost_trued_at ?? null,
    costTruedSource: zeile.cost_trued_source ?? null,
    costTruingAttempts: zeile.cost_truing_attempts ?? 0,
  };
}

function anrufKennungenFelder(zeile) {
  return {
    telnyxConversationId: zeile.telnyx_conversation_id ?? null,
    elevenlabsConversationId: zeile.elevenlabs_conversation_id ?? null,
    sipCallId: zeile.sip_call_id ?? null,
    instanz: zeile.instanz ?? null,
    costProfile: zeile.cost_profile ?? null,
    callerTurns: zeile.caller_turns ?? 0,
    result: zeile.result ?? null,
    consults: zeile.consults ?? null,
    lookupLog: zeile.lookup_log ?? null,
    noSpeechStreak: Number(zeile.no_speech_streak),
    lookups: Number(zeile.lookups),
    consultPolledAtMs: Number(zeile.consult_polled_at_ms),
  };
}

function pruefeAnrufZustand(zeile) {
  if (anrufZustandVon(zeile.status) === null) {
    throw new Error(`Anruf ${zeile.id}: unbekannter Zustand "${zeile.status}"`);
  }
}

function rowToCall(zeile, segmentsByCall, itemIdsByCall) {
  pruefeAnrufZustand(zeile);
  return {
    ...anrufStammFelder(zeile),
    ...anrufVerlaufFelder(zeile),
    endedAt: zeile.ended_at,
    transcript: segmentsByCall.get(zeile.id) || [],
    ...anrufAbschlussFelder(zeile),
    ...anrufKostenFelder(zeile),
    ...anrufKennungenFelder(zeile),
    actionItemIds: itemIdsByCall.get(zeile.id) || [],
    webhookAnchors: zeile.webhook_anchors ?? [],
    ...absenderWahrheitFelder(zeile),
    ...elDetektorFelder(zeile),
    ...brueckenZustandFelder(zeile),
    ...brueckenKennungFelder(zeile),
  };
}

function rowToActionItem(r) {
  return {
    id: r.id,
    callId: r.call_id,
    text: r.text,
    type: r.type,
    done: r.done,
    createdAt: r.created_at,
  };
}

function rowToUsage(r, tenantId) {
  return {
    inputTokens: Number(r.input_tokens),
    outputTokens: Number(r.output_tokens),
    costCents: hydratedCostCents(r.cost_eur, tenantId),
    costMicroCentsRem: 0,
    calls: Number(r.calls),
    spendMonthKey: r.spend_month_key ?? null,
    spendMonthCostCents: Number(r.spend_month_cost_cents ?? 0),
    costCorrectionMicroCentsRem: Number(r.cost_correction_micro_cents_rem ?? 0),
    ttsCharacters: Number(r.tts_characters ?? 0),
    budgetPeriodKey: r.budget_period_key ?? null,
    budgetPeriodBaselineCents: Number(r.budget_period_baseline_cents ?? 0),
  };
}

function rowToNotification(r) {
  return { id: r.id, title: r.title, body: r.body, callId: r.call_id, at: r.at };
}

async function flush(client, state, { preFlush, anleger }) {
  const [beginn, frist] = flushAnfang();
  await client.query(beginn.text);
  try {
    await client.query(frist.text, frist.params);
    if (preFlush) await preFlush(client);
    const nummern = [];
    const auftraege = [];
    const angelegt = await anleger.anlegen(client, state.tenants);
    for (const tenant of state.tenants) {
      await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [tenant.id]);
      await flushTenantScope(client, state, { tenantId: tenant.id, nummern, auftraege });
    }
    await client.query("COMMIT");
    for (const kennung of angelegt) anleger.alsBekannt(kennung);
    nummernSchreiber.bestaetigen(nummern);
    auftraegeSchreiber.bestaetigen(auftraege);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

async function flushTenantScope(client, state, { tenantId, nummern, auftraege }) {
  nummern.push(...(await nummernSchreiber.schreiben(client, state.numbers, { tenantId })));
  auftraege.push(...(await auftraegeSchreiber.schreiben(client, state.provisioningJobs, { tenantId })));
}

function anrufStammWerte(call, tenantId) {
  return [
    call.id,
    tenantId,
    call.streamToken,
    call.twilioSid,
    call.direction,
    call.from,
    call.to,
    call.goal,
    call.briefing,
    call.constraints,
    call.callerName,
    call.language,
    call.maxDurationS,
    call.requestedBy,
    call.status,
    call.startedAt,
    call.answeredAt,
    call.endedAt,
    call.summary,
    serializeObjective(call.objectiveAchieved),
    call.provider || DEFAULT_PROVIDER,
    call.context ? JSON.stringify(call.context) : null,
    call.failureReason ?? null,
    call.billedAt ?? null,
    call.callControlId ?? null,
    call.assistantId ?? null,
  ];
}

function anrufMandatKostenWerte(call) {
  return [
    call.diagnostic === true,
    call.mandate ? JSON.stringify(call.mandate) : null,
    call.estimatedCostCents ?? null,
    call.actualCostMicroCents ?? null,
    call.costTruedAt ?? null,
    call.costTruedSource ?? null,
    call.costTruingAttempts ?? 0,
  ];
}

function anrufKennungenErgebnisWerte(call) {
  return [
    call.telnyxConversationId ?? null,
    call.callerTurns ?? 0,
    call.result ? JSON.stringify(call.result) : null,
    call.consults ? JSON.stringify(call.consults) : null,
    call.estimatedCostSpendMonthKey ?? null,
    call.estimatedCostPeriodKey ?? null,
    call.elevenlabsConversationId ?? null,
    call.answeredUnclearReason ?? null,
  ];
}

function anrufTerminWerte(call) {
  return [
    call.appointmentDate ?? null,
    call.appointmentTime ?? null,
    call.amount ?? null,
    call.currency ?? null,
    call.calleeConfirmedTimezone ?? null,
    call.calleeConfirmedTimezoneOrigin ?? null,
    call.calleeConfirmedTimezoneAt ?? null,
    call.sipCallId ?? null,
  ];
}

function anrufPosteingangWerte(call) {
  return [
    call.openingLine ?? null,
    call.openingLineSha256 ?? null,
    call.lookupLog ? JSON.stringify(call.lookupLog) : null,
    call.calleeIsOwner === true,
    call.inboxEntryAt ?? null,
    call.inboxSeenAt ?? null,
  ];
}

function callRowValues(call, tenantId) {
  return [
    ...anrufStammWerte(call, tenantId),
    ...anrufMandatKostenWerte(call),
    ...anrufKennungenErgebnisWerte(call),
    ...anrufTerminWerte(call),
    ...anrufPosteingangWerte(call),
    ...absenderWahrheitWerte(call),
    call.costProfile ?? null,
    ...elDetektorWerte(call),
    call.webhookAnchors?.length ? JSON.stringify(call.webhookAnchors) : null,
    ...brueckenZustandWerte(call),
    call.callerIsOwner === true,
    ...brueckenKennungWerte(call),
    call.instanz ?? null,
    call.noSpeechStreak ?? 0,
    call.lookups ?? 0,
    call.consultPolledAtMs ?? 0,
    call.languageExplicit === true,
  ];
}

async function offeneAnrufeSchreiben(client, state, gebunden) {
  let ersterFehler = null;
  for (const tenant of state.tenants) {
    const { calls } = ops.tenantCallScope(state, tenant.id);
    const offen = calls
      .map((call) => [call, anrufAbdruck(call, tenant.id)])
      .filter(([call, abdruck]) => gebunden.has(call.id) || geschriebeneAnrufe.get(call) !== abdruck);
    if (!offen.length) continue;
    try {
      const geschrieben = await inMandantTransaktion(client, tenant.id, () => anrufeSchreiben(client, { state, tenantId: tenant.id, offen, gebunden }));
      for (const [call, abdruck] of geschrieben) geschriebeneAnrufe.set(call, abdruck);
    } catch (fehler) {
      console.error("[pg] Anrufe speichern fehlgeschlagen:", fehler.message);
      ersterFehler ??= fehler;
    }
  }
  return ersterFehler;
}

async function anrufeSchreiben(client, { state, tenantId, offen, gebunden }) {
  const geschrieben = [];
  for (const [c, abdruck] of offen) {
    if (geschriebeneAnrufe.has(c) && (await client.query(`SELECT 1 FROM call WHERE tenant_id = $1 AND id = $2 FOR KEY SHARE`, [tenantId, c.id])).rows.length === 0) {
      state.calls.splice(state.calls.indexOf(c), 1);
      gebunden.delete(c.id);
      continue;
    }
    await schreibeAnrufZeile(client, tenantId, c);
    geschrieben.push([c, abdruck]);
  }
  return geschrieben;
}

function anlegenMitMerkmal({ einreihen, anlegenGescheitert }) {
  return macheAnrufAnlegen({
    einreihen,
    schreiben: (client, call) => anrufZeileAnlegen(client, call).catch((fehler) => {
      anlegenGescheitert.add(call.id);
      throw fehler;
    }),
  });
}

function anrufZeileAnlegen(client, call) {
  return inMandantTransaktion(client, call.tenantId, () => schreibeAnrufZeile(client, call.tenantId, call));
}

async function schreibeAnrufZeile(client, tenantId, call) {
  await client.query(
      `INSERT INTO call
         (id, tenant_id, stream_token, twilio_sid, direction, from_e164, to_e164, goal,
          briefing, constraints, caller_name, language, max_duration_s, requested_by,
          status, started_at, answered_at, ended_at, summary, objective_achieved, provider,
          context, failure_reason, billed_at,
          call_control_id, assistant_id, diagnostic, mandate,
          estimated_cost_cents, actual_cost_micro_cents, cost_trued_at,
          cost_trued_source, cost_truing_attempts, telnyx_conversation_id, caller_turns, result,
          consults, estimated_cost_spend_month_key, estimated_cost_period_key,
          elevenlabs_conversation_id, answered_unclear_reason,
          appointment_date, appointment_time, amount, currency,
          callee_confirmed_timezone, callee_confirmed_timezone_origin,
          callee_confirmed_timezone_at, sip_call_id, opening_line, opening_line_sha256,
          lookup_log, callee_is_owner, inbox_entry_at, inbox_seen_at,
          from_actual_e164, from_source, cost_profile,
          el_detector_counts, webhook_anchors, el_bound_at, el_fallback_at, el_nachlauf_started_at,
          caller_is_owner, bridged_at, el_call_control_id, instanz,
          no_speech_streak, lookups, consult_polled_at_ms, language_explicit)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48,$49,$50,$51,$52,$53,$54,$55,$56,$57,$58,$59,$60,$61,$62,$63,$64,$65,$66,$67,$68,$69,$70,$71)
       ON CONFLICT (id) DO UPDATE SET
         twilio_sid=EXCLUDED.twilio_sid,
         status=CASE WHEN call.status = 'active' THEN EXCLUDED.status ELSE call.status END,
         answered_at=EXCLUDED.answered_at,
         ended_at=CASE WHEN call.status = 'active' THEN EXCLUDED.ended_at ELSE call.ended_at END,
         failure_reason=CASE WHEN call.status = 'active' AND EXCLUDED.status <> 'active' THEN COALESCE(call.failure_reason, EXCLUDED.failure_reason) ELSE call.failure_reason END,
         billed_at=COALESCE(call.billed_at, EXCLUDED.billed_at),
         assistant_id=EXCLUDED.assistant_id,
         estimated_cost_cents=COALESCE(EXCLUDED.estimated_cost_cents, call.estimated_cost_cents),
         telnyx_conversation_id=EXCLUDED.telnyx_conversation_id,
         estimated_cost_spend_month_key=EXCLUDED.estimated_cost_spend_month_key,
         estimated_cost_period_key=EXCLUDED.estimated_cost_period_key,
         elevenlabs_conversation_id=COALESCE(call.elevenlabs_conversation_id, EXCLUDED.elevenlabs_conversation_id),
         answered_unclear_reason=EXCLUDED.answered_unclear_reason,
         inbox_entry_at=COALESCE(call.inbox_entry_at, EXCLUDED.inbox_entry_at), inbox_seen_at=COALESCE(call.inbox_seen_at, EXCLUDED.inbox_seen_at),
         el_detector_counts=EXCLUDED.el_detector_counts,
         webhook_anchors=EXCLUDED.webhook_anchors,
         el_bound_at=COALESCE(call.el_bound_at, EXCLUDED.el_bound_at),
         bridged_at=EXCLUDED.bridged_at`,
      callRowValues(call, tenantId),
    );
}

function rowToNumber(r) {
  return nummernSchreiber.alsGelesen({
    id: r.id, e164: r.e164, tenantId: r.tenant_id, provider: r.provider, status: r.status,
    providerNumberId: r.provider_number_id,
    paymentIntentId: r.payment_intent_id ?? null,
    country: r.country ?? null,
    providerAgentPhoneNumberId: r.provider_agent_phone_number_id ?? null,
    ...inboundTrunkBelegFelder(r),
    ...(r.monthly_cost_cents === null || r.monthly_cost_cents === undefined
      ? {} : { monthlyCostCents: r.monthly_cost_cents }),
  });
}

function rowToProvisioningJob(zeile) {
  return auftraegeSchreiber.alsGelesen({
    id: zeile.id,
    tenantId: zeile.tenant_id,
    numberId: zeile.number_id,
    kind: zeile.kind,
    status: zeile.status,
    idempotencyKey: zeile.idempotency_key,
    attempts: zeile.attempts,
    lastError: zeile.last_error ?? null,
    createdAt:
      zeile.created_at instanceof Date ? zeile.created_at.toISOString() : zeile.created_at,
  });
}

function rowToTenantBudget(zeile) {
  return {
    tenantId: zeile.tenant_id,
    budgetCents: Number(zeile.budget_cents),
    hardCapCents: Number(zeile.hard_cap_cents),
  };
}

function serializeObjective(value) {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : String(value);
}

function deserializeObjective(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}
