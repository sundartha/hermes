import { abfragefristAnRolleSetzen } from "../db/abfragefrist.ts";
import { laufendeAdresse } from "../utils/eingang.ts";
import { createPgPoolRunner, mitDirekterVerbindung } from "./pg-runner.js";
import { macheLaufendeVerbindung } from "./verbindung.ts";
import { macheSchreibstand } from "./schreibstand.ts";
import { macheSpeicherSperre } from "./sperre.js";
import {
  besitzLage as besitzLageVon,
  makeInstanzTakt,
} from "./instanz-besitz.js";
import { macheDatenbankzustand } from "./datenbankzustand-sql.ts";

import { macheAnrufkostenFassade, makePostgresAnrufkosten } from "./anrufkosten-sql.ts";
import { makePostgresPreisliste } from "./preisliste-sql.ts";

import { makePostgresLeitungsplaetze } from "./leitungsplaetze-pg.ts";
import { makePostgresAnrufstartMarker } from "./anrufstart-marker.ts";
import { makePostgresAnrufstartFehler } from "./anrufstart-fehler-sql.ts";
import { macheLeitungAuflegenSql } from "./leitung-auflegen-sql.ts";
import { macheLeitungNachfrageSql } from "./leitung-nachfrage-sql.ts";
import { macheTexteFassade, makePostgresTexteErzeugt } from "./texte-erzeugt.ts";

import * as anrufFelder from "./anruf-felder.ts";
import * as anrufRueckfragen from "./anruf-rueckfragen.ts";

export const { schreibvorgaenge, schreibreihe, wache } = macheSchreibstand();

async function oeffnePgSpeicher(makePgStore, { runner, direkt }) {
  const store = makePgStore(runner, { schreibvorgaenge, schreibreihe, wache });
  await direkt(async (startRunner) => {
    await startRunner.withClient(abfragefristAnRolleSetzen);
    await store.init(startRunner);
  });
  return store;
}

export const eigeneKennung = async () => (await import("./eigene-kennung.ts")).EIGENE_KENNUNG;

async function createPgBackend() {
  const [{ config }, kennung] = await Promise.all([import("../config.ts"), eigeneKennung()]);
  const { makePgStore } = await import("./pg.js");
  const startSperre = await import("./start-sperre.js");
  const { makeStripeEreignisRegister } = await import("./stripe-ereignis-register.ts");
  const { runner, poolZustand } = await createPgPoolRunner(laufendeAdresse(config.store));
  const direkt = (arbeit) => mitDirekterVerbindung(config.store.databaseUrl, arbeit);
  const schreiber = schreibvorgaenge.laeufer(runner);
  const store = await oeffnePgSpeicher(makePgStore, { runner, direkt });
  const mitStartSperre = (routine, arbeit) => direkt((startRunner) => startSperre.mitStartSperre(startRunner, routine, arbeit));
  const starteInstanzTakt = async (optionen) => {
    const takt = makeInstanzTakt(runner, { ...optionen, kennung });
    await takt.starten();
    return { stoppen: takt.stoppen, abmelden: takt.abmelden };
  };
  return {
    ...store,

    runner,
    schreiber,
    poolZustand,
    pruefeVerbindung: () => runner.withClient((client) => client.query("SELECT 1")),
    mitStartSperre,
    besitzLage: () => besitzLageVon(runner, kennung),
    starteInstanzTakt,
    datenbankzustand: macheDatenbankzustand(runner),

    stripeEreignisRegister: makeStripeEreignisRegister(schreiber),
    anrufkosten: makePostgresAnrufkosten(runner, schreiber),
    preisliste: makePostgresPreisliste(runner),

    leitungsplaetze: makePostgresLeitungsplaetze(schreiber),
    anrufstartMarker: makePostgresAnrufstartMarker(schreiber),
    anrufstartFehler: makePostgresAnrufstartFehler(schreiber),
    ...macheLeitungAuflegenSql({ runner, schreiber }),
    ...macheLeitungNachfrageSql({ runner, schreiber }),
    texteErzeugt: makePostgresTexteErzeugt(runner),
  };
}

let offenesBackend = null;
let oeffnung = null;

function setzeBackend(neu) {
  offenesBackend = neu;

  stripeEreignisRegister = neu.stripeEreignisRegister;
}

async function pgOeffnen() {
  let ursache = null;
  try {
    setzeBackend(await createPgBackend());
  } catch (err) {
    ursache = err && err.message ? err.message : String(err);
  }
  if (ursache !== null) {
    console.error(
      "[store] FATAL: pg-Backend nicht initialisierbar. " +
        "DB unerreichbar oder Init fehlgeschlagen. Ursache: " +
        ursache,
    );
    process.exit(1);
  }
}

export function oeffneSpeicher() {
  if (!oeffnung) {
    oeffnung = pgOeffnen();
  }
  return oeffnung;
}

function geoeffnetesBackend() {
  if (offenesBackend) return offenesBackend;
  throw new Error("[store] Speicher nicht geoeffnet: oeffneSpeicher() muss vor dem ersten Zugriff laufen.");
}

const backend = new Proxy(
  {},
  { get: (_ziel, name) => (...argumente) => geoeffnetesBackend()[name](...argumente) },
);

export const leseVerbindung = macheLaufendeVerbindung(() => geoeffnetesBackend().runner);
export const schreibVerbindung = macheLaufendeVerbindung(() => geoeffnetesBackend().schreiber);

export const withStoreLock = macheSpeicherSperre();

const aktiverStripeAbgleich = () => geoeffnetesBackend().stripeAbgleich;

export const stripeAbgleich = {
  melde: (kunde) => aktiverStripeAbgleich().melde(kunde),
  uhr: () => aktiverStripeAbgleich().uhr(),
  ergebnisSeit: (kunde, zeit) => aktiverStripeAbgleich().ergebnisSeit(kunde, zeit),
  erledige: (kunde, gelesen) => aktiverStripeAbgleich().erledige(kunde, gelesen),
  lage: (kunde) => aktiverStripeAbgleich().lage(kunde),
  vermerkeFehlversuch: (kunde, versuch) => aktiverStripeAbgleich().vermerkeFehlversuch(kunde, versuch),
  faellige: (jetzt) => aktiverStripeAbgleich().faellige(jetzt),
  zuAlarmieren: (abVersuchen) => aktiverStripeAbgleich().zuAlarmieren(abVersuchen),
  vermerkeAlarm: (kunden, jetzt) => aktiverStripeAbgleich().vermerkeAlarm(kunden, jetzt),
  loescheErledigte: (vor) => aktiverStripeAbgleich().loescheErledigte(vor),
};

export const anrufkosten = macheAnrufkostenFassade(() => geoeffnetesBackend().anrufkosten);

const aktivePreisliste = () => geoeffnetesBackend().preisliste;

export const preisliste = {
  stand: () => aktivePreisliste().stand(),
  hatPreise: () => aktivePreisliste().hatPreise(),
  preisJeMinute: (nummern) => aktivePreisliste().preisJeMinute(nummern),
  mitVorwahlpreisen: (arbeit) => aktivePreisliste().mitVorwahlpreisen(arbeit),
  uebernimm: (fassung) => aktivePreisliste().uebernimm(fassung),
};

export let stripeEreignisRegister = null;

const aktiveLeitungsplaetze = () => geoeffnetesBackend().leitungsplaetze;

export const leitungsplaetze = {
  pruefenAusgehend: (anfrage) => aktiveLeitungsplaetze().pruefenAusgehend(anfrage),
  belegenAusgehend: (anfrage) => aktiveLeitungsplaetze().belegenAusgehend(anfrage),
  belegung: () => aktiveLeitungsplaetze().belegung(),
  belegteAnrufe: (callIds) => aktiveLeitungsplaetze().belegteAnrufe(callIds),
};

const aktiverAnrufstartMarker = () => geoeffnetesBackend().anrufstartMarker;

export const anrufstartMarker = {
  setze: (anfrage) => aktiverAnrufstartMarker().setze(anfrage),
  lies: (callId) => aktiverAnrufstartMarker().lies(callId),
  vermerkeAuftrag: (auftrag) => aktiverAnrufstartMarker().vermerkeAuftrag(auftrag),
  nimmAusZuordnung: (callId) => aktiverAnrufstartMarker().nimmAusZuordnung(callId),
  ordneLeitungZu: (meldung) => aktiverAnrufstartMarker().ordneLeitungZu(meldung),
};

const aktiveAnrufstartFehler = () => geoeffnetesBackend().anrufstartFehler;

export const anrufstartFehler = {
  ablegen: (meldung) => aktiveAnrufstartFehler().ablegen(meldung),
  grundZu: (conversationId) => aktiveAnrufstartFehler().grundZu(conversationId),
};

export const texteErzeugt = macheTexteFassade(() => offenesBackend?.texteErzeugt);

export const {
  poolZustand,
  pruefeVerbindung,
  mitStartSperre,
  starteInstanzTakt,
  datenbankzustand,
  schreibvorgaengeAbwarten,
  imArbeitsschritt,

  newId,

  kundenmailVormerken,
  kundenmailFreigeben,
  kundenmailVerwerfen,

  vermerkeAuflegen,
  faelligeAuflegungen,
  verschiebeAuflegen,
  auflegenErledigt,
  kundeDerLeitung,
  faelligeNachfragen,
  vermerkeLeitungLebt,
  getCalendar,

  ausfallSql,
} = backend;

export function besitzLage() {
  return backend.besitzLage();
}

export function nachLaufendenSchreibern(tenantId, loeschen) {
  return backend.nachLaufendenSchreibern(tenantId, loeschen);
}

export {
  newId as newIdImZustand,
  classifyCallTime,
  hasPrunedSomething,

  takeOpeningAnswerOrWait as takeOpeningAnswerOrWaitImZustand,
  hasOpenInCallConsult,
} from "./state-ops.js";

export { ELEVENLABS_HOECHSTDAUER_S } from "../begriffe/eingang.ts";

export {
  publicCall,

  upcomingCalendar,
} from "./views.ts";

export {
  DEFAULT_GREETING,
  defaultSettings,

  demoCalendar,
} from "./leerzustaende.js";

export { arbeitGehoertLebenderFremder } from "./zustand/besitz.js";
export { LEBENDE_SQL } from "./instanz-besitz.js";
export { besitzLageVon };

export { bisZeitpunkt, geltendeFristMs, ohneZeitpunkt, pruefeZeitpunkt } from "../db/antwortfrist.ts";
export { mitSchritten } from "../db/arbeitsschritt.ts";
export { imMandantenArbeit, inEigenerTransaktion, inTransaktion, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";
export { innerhalbVerbindungsfrist } from "../db/verbindungsfrist.ts";
export { createPgPoolRunner };
export { macheDatenbankzustand };
export { speicherBereiche } from "./bereiche.js";

export { kundenmailEintragen, makeKundenmailAblage } from "./kundenmail-sql.ts";
export { makePostgresPreisliste };

export {
  ANBIETER,
  AUSGEHEND_JE_KUNDE,
  BEDARF,
  LEITUNGSPLATZ_ENTSCHEIDUNG,
  WARTENDE_GESAMT,
  WARTENDE_JE_KUNDE,
  belegungAus,
  entscheideAus,
  entscheideEingehendAus,
  entscheideWartendeAus,
  ladeGrenzen,
} from "./leitungsplaetze.ts";
export { makePostgresLeitungsplaetze, makePostgresAnrufstartMarker };

export { PLATZART, PLATZ_FRIST_SQL, belegeAufVerbindung } from "./leitungsplaetze-pg.ts";
export { ENDE_NACHTRAG_SQL, ENDE_NACHTRAG_WERTE, macheAnrufendeSql } from "./anrufe.js";
export { findeAnrufZuKennung, kundenMitLaufendenAnrufen, macheAnrufFinden } from "./anruf-finden.ts";
export { neuerAnruf } from "./neuer-anruf.ts";
export { imMandanten } from "./im-mandanten.ts";
export { beanspruecheJeKunde, faelligeInPortionen, jeKundeMitFaelligem, wirfGesammelt } from "./kunde-mit-faelligem.ts";
export { macheLesefrist } from "./lesefrist.ts";
export { mitZeitgrenze } from "./zeitgrenze.ts";
export { anrufFelder, anrufRueckfragen };
