import type { GespeicherterAnruf, UebersetzbarerAnruf } from "../begriffe/eingang.ts";
import { config, ergebnisWartezeitMs } from "../config.ts";
import {
  findeAnrufZuKennung,
  macheAktionspunkteSql,
  macheAnrufFinden,
  macheAnrufendeSql,
  macheOffeneSprachminutenSql,
  wirfGesammelt,
} from "../store/eingang.js";
import { jetztDatum } from "../utils/eingang.ts";
import { macheAktiveAnrufeSql } from "./aktive-anrufe-sql.ts";
import { macheAnrufAnlegen } from "./anruf-anlegen.ts";
import { macheAnrufExport } from "./anruf-export-sql.ts";
import { macheAnrufFelder, zeileFehlt } from "./anruf-felder-schreiben.ts";
import { ANSICHT_SPALTEN, anrufAusZeile, macheAnrufSuche, wacheNachLesen, zeilenZuAnrufen } from "./anruf-lesen.ts";
import { macheAnrufNummernSql } from "./anruf-nummern-sql.ts";
import { macheAnrufMarken, macheAnrufSchreiben, nurVomErsten } from "./anruf-schreiben.ts";
import { macheAnrufSucheSql } from "./anruf-suche-sql.ts";
import { macheAnrufUebernehmen } from "./anruf-uebernehmen-sql.ts";
import { type AnrufZeileAendern, macheAnrufZeileAendern } from "./anruf-zeile-aendern-sql.ts";
import { abgelaufenesAufraeumen, anrufeDesKundenLoeschen } from "./anrufe-loeschen-sql.ts";
import { macheAusgehendeZaehlen } from "./ausgehende-zaehlen-sql.ts";
import { faelligeTranskripteLoeschen, macheGespraechsverlauf } from "./gespraechsverlauf-sql.ts";
import { mitLeseFristWarten } from "./lesefrist.ts";
import { macheAnrufePosteingangSql } from "./posteingang-anrufe-sql.ts";
import { macheRueckfragen } from "./rueckfragen-schreiben.ts";
import type { Laeufer, Schreibreihe, Schreibvorgaenge, Verbindung, WacheRegister } from "./typen.ts";

export interface Abhaengigkeiten {
  lesend: Laeufer;
  schreibend: Laeufer;
  schreibvorgaenge: Schreibvorgaenge;
  schreibreihe: Schreibreihe;
  wache: WacheRegister;
  nachLaufendenSchreibern: <Ergebnis>(tenantId: string, loeschen: () => Promise<Ergebnis>) => Promise<Ergebnis>;
}

export interface Endeoptionen {
  grund?: string | null;
  endedAt?: string;
  abgehobenUm?: string | null;
  auflegenAusser?: string[] | null;
}

export interface Ende extends Endeoptionen {
  status: string;
}

export type Gespeichert = Promise<GespeicherterAnruf | null>;
type Endeschritt = (kontext: { abgehoben: string | null }, callId: string, ende: Ende) => Gespeichert;

interface Anrufende {
  beende: Endeschritt;
  beendeEinmal: Endeschritt;
}

interface Posteingangsabruf {
  limit: number;
  includeSeen: boolean;
  uebersetzen?: (anrufe: UebersetzbarerAnruf[]) => Promise<UebersetzbarerAnruf[]>;
}

function macheBeenden(anrufende: Anrufende, wache: WacheRegister) {
  const mit =
    (schritt: Endeschritt) =>
    async (callId: string, ende: Ende): Gespeichert => {
      const abgehoben = wache.abgehobenVon(callId);
      const anruf = await schritt({ abgehoben }, callId, ende);
      wache.beenden(callId);
      if (abgehoben && anruf && !anruf.answeredAt) anruf.answeredAt = abgehoben;
      return anruf;
    };
  return { beende: mit(anrufende.beende), beendeEinmal: mit(anrufende.beendeEinmal) };
}

function macheNachgefuehrt(wache: WacheRegister) {
  return <Werte extends unknown[]>(schreiben: (callId: string, ...werte: Werte) => Gespeichert) =>
    async (callId: string, ...werte: Werte): Gespeichert => {
      const anruf = await schreiben(callId, ...werte);
      wache.nachfuehren(anruf);
      return anruf;
    };
}

function macheAbheben(wache: WacheRegister, schreiben: (callId: string, abgehobenUm?: string | null) => Gespeichert) {
  return async (callId: string, abgehobenUm?: string | null): Gespeichert => {
    const abgehoben = abgehobenUm ?? jetztDatum().toISOString();
    try {
      return await schreiben(callId, abgehobenUm);
    } catch (fehler) {
      wache.abhebenMerken(callId, abgehoben);
      throw fehler;
    }
  };
}

function macheZeileAendern({ lesend, schreibreihe }: Pick<Abhaengigkeiten, "lesend" | "schreibreihe">) {
  const schreibeMitVerbindung = <T>(callId: string, arbeit: (client: Verbindung) => Promise<T>): Promise<T> =>
    schreibreihe.schreibeJeAnruf(callId, () => lesend.withClient(arbeit));
  const aendern = macheAnrufZeileAendern({ schreibeMitVerbindung, findeAnrufZuKennung, anrufAusZeile });
  const anrufZeileAendern: AnrufZeileAendern = (aenderung) => {
    const lauf = aendern(aenderung);
    schreibreihe.merke(aenderung.callId, lauf);
    return lauf;
  };
  return { schreibeMitVerbindung, anrufZeileAendern };
}

function macheAufbewahrung({ lesend, schreibend, wache }: Abhaengigkeiten) {
  return async (retentionDays = config.privacy.retentionDays, evidenceRetentionDays = config.privacy.evidenceRetentionDays) => {
    const fristen = { retentionDays, evidenceRetentionDays };
    const { geloescht, kennungen, fehler } = await abgelaufenesAufraeumen({ runner: lesend, schreiber: schreibend }, fristen);
    for (const callId of kennungen) wache.austragen(callId);
    wirfGesammelt("Aufbewahrung", fehler);
    return geloescht;
  };
}

function macheAnsichten({ lesend, schreibend, wache }: Abhaengigkeiten) {
  const anrufExport = macheAnrufExport({ runner: lesend, zeilenZuAnrufen, ansichtSpalten: ANSICHT_SPALTEN });
  const posteingang = macheAktionspunkteSql({ runner: lesend, schreiber: schreibend, findeAnrufZuKennung });
  const posteingangAnrufe = macheAnrufePosteingangSql({ runner: lesend, schreiber: schreibend, zeilenZuAnrufen });
  return {
    fuerAnsicht: anrufExport.fuerAnsicht,
    zaehleSeit: anrufExport.zaehleSeit,
    einzeln: async (callId: string, { mandant }: { mandant: string }): Gespeichert => {
      const gelesen = await anrufExport.einzelnFuerAnsicht(mandant, callId);
      wacheNachLesen(wache, { callId, nurUnter: { mandant } }, gelesen);
      return gelesen;
    },
    export: async (tenantId: string) => {
      const { calls, actionItems } = await anrufExport.lies(tenantId);
      const notifications = await posteingang.meldungenLesen(tenantId);
      const callIds = new Set<unknown>(calls.map((call) => call.id));
      return {
        tenantId,
        exportedAt: jetztDatum().toISOString(),
        calls,
        actionItems: actionItems.filter((punkt) => callIds.has(punkt.callId)),
        notifications: notifications.filter((meldung) => callIds.has(meldung["callId"])),
      };
    },
    posteingangAbrufen: async (tenantId: string, optionen: Posteingangsabruf) => {
      const aufgaben = await posteingang.aufgabenLesen(tenantId);
      const offeneTexte = (callId: string): string[] =>
        aufgaben
          .filter((punkt) => punkt["callId"] === callId && !punkt["done"])
          .reverse()
          .map((punkt) => punkt.text);
      return posteingangAnrufe.abrufen(tenantId, { ...optionen, offeneTexte, uhr: () => jetztDatum() });
    },
  };
}

function macheVerwaltung(abhaengigkeiten: Abhaengigkeiten) {
  const { lesend, schreibend, nachLaufendenSchreibern } = abhaengigkeiten;
  return {
    aufbewahren: macheAufbewahrung(abhaengigkeiten),
    transkripteAufraeumen: () => faelligeTranskripteLoeschen({ runner: lesend, schreiber: schreibend }),
    kundenLoeschen: (tenantId: string) => nachLaufendenSchreibern(tenantId, () => anrufeDesKundenLoeschen(lesend, tenantId)),
    offeneSprachminuten: macheOffeneSprachminutenSql({ runner: lesend, zeileZuAnruf: (zeile) => zeilenZuAnrufen([zeile], [], [])[0] }),
  };
}

function macheSuchen({ lesend, schreibvorgaenge }: Abhaengigkeiten) {
  const anrufFinden = macheAnrufFinden(lesend);
  const geschrieben = (callId: string): Promise<void> =>
    mitLeseFristWarten(
      schreibvorgaenge.momentaufnahme((anderer) => anderer !== undefined && anderer !== callId),
      "anruf: Lesefrist beim Schreiben anderer Anrufe abgelaufen",
    );
  return {
    aktive: macheAktiveAnrufeSql({ runner: lesend, anrufFinden }),
    nummern: macheAnrufNummernSql({ anrufFinden }),
    konversationen: macheAnrufSucheSql({ anrufFinden, geschrieben }),
  };
}

function macheSchreibwege(abhaengigkeiten: Abhaengigkeiten) {
  const { lesend: runner, wache, schreibreihe } = abhaengigkeiten;
  const lesen = macheAnrufSuche({ runner, wache, schreibreihe });
  const lese = lesen.leseAnrufInReihe;
  const { schreibeMitVerbindung, anrufZeileAendern } = macheZeileAendern(abhaengigkeiten);
  const schreibeAnruf = macheAnrufSchreiben({
    runner,
    schreibreihe,
    lese,
    zeileFehlt: (callId) => { zeileFehlt({ wache, schreibreihe }, callId); },
  });
  return {
    lesen,
    ende: macheBeenden(macheAnrufendeSql({ schreibeAnruf, nurVomErsten, ergebnisWartezeitMs }), wache),
    marken: macheAnrufMarken({ runner, schreibreihe, lese, schreibeAnruf }),
    felder: macheAnrufFelder({ wache, schreibreihe, anrufZeileAendern, schreibeMitVerbindung }),
    rueckfragen: macheRueckfragen(anrufZeileAendern),
    verlauf: macheGespraechsverlauf({
      runner,
      schreibeJeAnruf: schreibreihe.schreibeJeAnruf,
      schreibeMitVerbindung,
      lese,
      leseMitVerbindung: lesen.leseAnrufMitClient,
    }),
  };
}

export interface Anrufwege extends ReturnType<typeof macheSchreibwege> {
  anlegen: ReturnType<typeof macheAnrufAnlegen>;
  uebernehmen: ReturnType<typeof macheAnrufUebernehmen>;
  zaehleAusgehende: ReturnType<typeof macheAusgehendeZaehlen>;
  ansichten: ReturnType<typeof macheAnsichten>;
  verwaltung: ReturnType<typeof macheVerwaltung>;
  suchen: ReturnType<typeof macheSuchen>;
}

export function macheAnrufwege(abhaengigkeiten: Abhaengigkeiten): Anrufwege {
  const { lesend, schreibend, schreibvorgaenge, schreibreihe, wache } = abhaengigkeiten;
  const { marken, ...schreibwege } = macheSchreibwege(abhaengigkeiten);
  const nachgefuehrt = macheNachgefuehrt(wache);
  return {
    ...schreibwege,
    marken: {
      ...marken,
      markAnswered: macheAbheben(wache, nachgefuehrt(marken.markAnswered)),
      recordBridgedAt: nachgefuehrt(marken.recordBridgedAt),
    },
    anlegen: macheAnrufAnlegen({ runner: lesend, schreiber: schreibend, wache, schreibreihe, schreibvorgaenge }),
    uebernehmen: macheAnrufUebernehmen(schreibend),
    zaehleAusgehende: macheAusgehendeZaehlen(lesend),
    ansichten: macheAnsichten(abhaengigkeiten),
    verwaltung: macheVerwaltung(abhaengigkeiten),
    suchen: macheSuchen(abhaengigkeiten),
  };
}
