import { config } from "../config.ts";
import { startFrist, jetztDatum } from "../utils/eingang.ts";
import { migrate } from "../db/migrate.js";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { pruefeSystemLeserNichtGeerbt } from "../db/ueber-alle-kunden.ts";
import { macheSchreibvorgaenge } from "./schreibvorgaenge.ts";
import { mitZeitgrenze } from "./webhook-zustellung.js";

import * as ops from "./state-ops.js";

import {
  BOOTSTRAP_TENANT_ID,
  KYC_LEVEL,
  TENANT_STATUS,

  NUTZUNG_DB_FRIST_MS,
} from "../begriffe/eingang.ts";

import { macheAnrufSpeicher } from "./anruf-speicher.ts";
import { macheWacheRegister } from "./wache-register.ts";
import { macheNachLaufendenSchreibern } from "./nach-laufenden-schreibern.ts";
import { macheSchreibreihe } from "./schreibreihe.ts";
import { anlegenAbwarten, lesefristMs } from "./lesefrist.ts";
import { findeAnrufZuKennung } from "./anruf-finden.ts";

import { macheNummernLesen, zeileZuNummer } from "./nummern-lesen.ts";
import { macheNummernSchreiben } from "./nummern-schreiben.ts";
import { macheNummernkaufAnspruch } from "./nummernkauf-anspruch-sql.ts";
import { macheNummernkaufSchreiben } from "./nummernkauf-schreiben-sql.ts";
import { macheErsatzAnfordern } from "./ersatz-anfordern.ts";

import {
  gebuehrBuchen,
  nutzungGelesen,
  turnBuchen,
} from "./nutzung-pg.js";
import { macheNutzungsereignisSql } from "./nutzungsereignis-sql.ts";
import { macheTtsZaehlerSql } from "./tts-zaehler-sql.js";
import { macheMinutenpaketSql } from "./minutenpaket-sql.ts";
import { makeStripeAbgleich } from "./stripe-abgleich-sql.ts";
import { makeKundenmailAblage } from "./kundenmail-sql.ts";

import { macheKalenderSql } from "./kalender-sql.js";

import { macheAktionspunkteSql } from "./posteingang-sql.ts";

import { macheAnrufpauseSql } from "./anrufpause-sql.js";
import { macheAusfallSql } from "./ausfall-sql.ts";

export { BOOTSTRAP_TENANT_ID };
export { macheSchreibvorgaenge };
export { macheSpeicherSperre } from "./sperre.js";

async function mitStartFrist(client, arbeit) {
  const { anheben, zuruecksetzen } = startFrist();
  await client.query(anheben.text, anheben.params);
  try {
    return await arbeit();
  } finally {
    await client.query(zuruecksetzen.text, zuruecksetzen.params);
  }
}

export { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";

const STANDORT_SPALTEN = Object.freeze({ country: "country", timezone: "timezone" });

export function macheSpeicher(runner, { schreibvorgaenge = macheSchreibvorgaenge(), ...optionen } = {}) {
  const gemeinsam = { schreibvorgaenge, schreibreihe: macheSchreibreihe(schreibvorgaenge), wache: macheWacheRegister() };
  return {
    ...makePgStore(runner, { ...optionen, ...gemeinsam }),
    ...macheAnrufSpeicher({ lesend: runner, schreibend: schreibvorgaenge.laeufer(runner), ...gemeinsam }),
  };
}

export function makePgStore(runner, { prepareSchema = migrate, einstellungenFristMs, kennung, wache, schreibvorgaenge, schreibreihe }) {
  const schreiber = schreibvorgaenge.laeufer(runner);

  async function init(startRunner = runner) {
    wache.leeren();
    await startRunner.withClient((client) => mitStartFrist(client, () => aufbauen(client, prepareSchema)));
  }

  const optionen = { runner, schreiber, fristMs: einstellungenFristMs };
  const anrufpause = macheAnrufpauseSql(optionen);
  const ausfallSql = macheAusfallSql(optionen);
  const nummernSql = { ...macheNummernLesen(optionen), ...macheNummernSchreiben({ schreiber, standortSpalten: STANDORT_SPALTEN, kennung }) };
  const nummernkaufSql = { ...macheNummernkaufAnspruch(schreiber), ...macheNummernkaufSchreiben(schreiber, zeileZuNummer), ...macheErsatzAnfordern(schreiber, zeileZuNummer) };
  const nutzungsereignisse = macheNutzungsereignisSql({ runner, schreiber });
  const ttsZaehler = macheTtsZaehlerSql({ schreiber });

  const kontext = { runner, schreiber, ttsZaehler, kalender: macheKalenderSql({ runner }), nutzungsereignisse, posteingang: macheAktionspunkteSql({ runner, schreiber, findeAnrufZuKennung }), nummernSql };

  return {
    init,
    schreibvorgaengeAbwarten: schreibvorgaenge.abwarten,
    imArbeitsschritt: macheArbeitsschritt({ runner, schreibreihe }),

    ...meldungStartnummerMethoden(kontext),
    ...aktionKalenderMethoden(kontext),

    newId: ops.newId,
    schreibeJeAnruf: schreibreihe.schreibeJeAnruf,
    nachLaufendenSchreibern: macheNachLaufendenSchreibern({ schreibvorgaenge, wache }),

    nummernSql: () => nummernSql,
    nummernkaufSql: () => nummernkaufSql,
    ...nummerMethoden(nummernSql),

    ...kostenBudgetMethoden(kontext),
    ...nutzungsereignisMethoden(kontext),
    ...minutenpaketMethoden({ runner, schreiber }),
    stripeAbgleich: makeStripeAbgleich({ runner, schreiber }),
    kundenmailVormerken: makeKundenmailAblage(schreiber).vormerken,
    kundenmailFreigeben: makeKundenmailAblage(schreiber).freigeben,
    kundenmailVerwerfen: makeKundenmailAblage(schreiber).verwerfen,

    anrufpauseGelesen: anrufpause.lesen,
    anrufpauseSetzen: anrufpause.schreiben,
    ausfallSql: () => ausfallSql,
  };
}

function macheArbeitsschritt({ runner, schreibreihe }) {
  const zuKunde = (tenantId, arbeit) =>
    runner.withClient((client) => imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, () => arbeit()));

  async function zuAnruf({ tenantId, callId }, arbeit) {
    try {
      await anlegenAbwarten(schreibreihe, callId);
      const imSchritt = (client) => imMandantenArbeit(client, { tenantId, fristMs: lesefristMs() }, () => arbeit());
      return await mitZeitgrenze(runner, { arbeit: imSchritt, nurFrist: true });
    } catch (err) {
      console.error("[pg] Arbeitsschritt zu einem Anruf fehlgeschlagen:", err.message);
      throw err;
    }
  }

  return ({ tenantId, callId }, arbeit) => (callId === undefined ? zuKunde(tenantId, arbeit) : zuAnruf({ tenantId, callId }, arbeit));
}

function nummerMethoden(nummernSql) {
  return {
    nummernbildVon: (tenantId) => nummernSql.nummernbildVon(tenantId),
    alleNummern: (optionen) => nummernSql.alleNummern(optionen),
    aktiveNummerVorhanden: () => nummernSql.aktiveNummerVorhanden(),
  };
}

function aktionKalenderMethoden({ posteingang, kalender }) {
  return {
    addActionItem: async (callId, text, type = "todo") => posteingang.anlegen(callId, { text, type }),
    toggleActionItem: (tenantId, id) => posteingang.umschalten(tenantId, id),

    getCalendar: (tenantId) => kalender.liste(tenantId),
  };
}

function kostenBudgetMethoden({ runner, schreiber, ttsZaehler }) {
  return {
    trackUsage: (tenantId, tokens, cfg) =>
      turnBuchen(schreiber, { tenantId, tokens, cfg, nowIso: jetztDatum().toISOString() }),
    usageOf: (tenantId) => nutzungGelesen(runner, tenantId),
    addResearchFeeCostCents: (tenantId, costCents) =>
      gebuehrBuchen(schreiber, { tenantId, costCents, nowIso: jetztDatum().toISOString(), quelle: "addResearchFeeCostCents" }),
    recordTtsCharacters: (chars) => ttsZaehler.buchen(chars),
  };
}

function minutenpaketMethoden({ runner, schreiber }) {
  const pakete = macheMinutenpaketSql({ runner, schreiber });
  return {
    minutenpaketAnlegen: pakete.minutenpaketAnlegen,
    minutenpaketZumAuftrag: pakete.minutenpaketZumAuftrag,
    offeneMinutenpakete: pakete.offeneMinutenpakete,
    kundenMitOffenemMinutenpaket: pakete.kundenMitOffenemMinutenpaket,
    minutenpaketGutschreiben: pakete.minutenpaketGutschreiben,
    minutenpaketStornieren: pakete.minutenpaketStornieren,
    zusatzminuten: pakete.zusatzminuten,
    paketrestMitnehmen: pakete.paketrestMitnehmen,
  };
}

function nutzungsereignisMethoden({ nutzungsereignisse }) {
  const schreiben = (eingabe) => nutzungsereignisse.schreibenPflicht(ops.baueUsageEvent(eingabe));
  return {
    recordUsageEventBestaetigt: schreiben,
    async recordUsageEventOhneVormerkung(eingabe) {
      await nutzungsereignisse.schreibenEinmal(ops.baueUsageEvent(eingabe));
    },
    gebuchteSprachminuten: (tenantId, abIso) => nutzungsereignisse.gebuchteMinuten(tenantId, abIso),
    gebuchteNummernmonate: (tenantId, monatsKey) => nutzungsereignisse.gebuchteNummernmonate(tenantId, monatsKey),
  };
}

function startnummerEintragen({ nummernSql }, { e164, tenantId, provider, mandant }) {
  const number = ops.startnummer(e164, { tenantId, provider });
  return nummernSql.startnummerAnlegen({ tenantId, number, mandant });
}

function meldungStartnummerMethoden(kontext) {
  const { posteingang } = kontext;
  return {
    addNotification(title, body, bezug) {
      const { callId, reason = null } = bezug !== null && typeof bezug === "object" ? bezug : { callId: bezug };
      if (!callId) return Promise.reject(new Error("Meldung braucht eine Anrufkennung"));
      return posteingang.benachrichtigen({ title, body, callId, reason });
    },

    async seedBootstrapNumber(e164, tenantId, provider) {
      await startnummerEintragen(kontext, { e164, tenantId, provider });
    },

    async bootstrapTenant(e164, tenantId, provider) {
      const mandant = { id: tenantId, status: TENANT_STATUS.ACTIVE };
      await startnummerEintragen(kontext, { e164, tenantId, provider, mandant });
    },
  };
}

async function betreiberAnmeldungEintragen(client) {
  const anmeldung = config.auth.ownerIdpSubject?.trim();
  if (!anmeldung) return;
  await client.query(`UPDATE tenant SET idp_subject = $2 WHERE id = $1 AND COALESCE(idp_subject, '') = ''`, [
    BOOTSTRAP_TENANT_ID,
    anmeldung,
  ]);
}

async function aufbauen(client, prepareSchema) {
  await prepareSchema(client, BOOTSTRAP_TENANT_ID);
  await pruefeSystemLeserNichtGeerbt(client);
  await betreiberAnmeldungEintragen(client);
  await client.query(`UPDATE tenant SET kyc_level = $2 WHERE id = $1 AND kyc_level IS NULL`, [
    BOOTSTRAP_TENANT_ID,
    KYC_LEVEL.ID_VERIFIED,
  ]);
}
