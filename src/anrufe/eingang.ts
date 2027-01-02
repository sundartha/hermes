import { besitzLage, leseVerbindung, schreibreihe, schreibVerbindung } from "../store/eingang.js";
import { type AnrufstartFehlerAblage, macheAnrufstartFehlerSql } from "./anrufstart-fehler-sql.ts";
import { type AnrufstartMarker, macheAnrufstartMarkerSql } from "./anrufstart-marker-sql.ts";
import {
  type Abhaengigkeiten as Fristenabhaengigkeiten,
  type FaelligeFrist,
  type Fristanfrage,
  type FristenSpeicher,
  type Laeufer,
  type Verbindung,
  macheFristenSql,
} from "./fristen-sql.ts";
import { type Ausfallmarken, macheAusfallSql } from "./ausfall-sql.ts";
import { type LeitungAuflegenSpeicher, macheLeitungAuflegenSql } from "./leitung-auflegen-sql.ts";
import { type LeitungNachfrageSpeicher, macheLeitungNachfrageSql } from "./leitung-nachfrage-sql.ts";
import { type Leitungsplaetze, macheLeitungsplaetzeSql, plaetzeUndFristenLoeschen } from "./leitungsplaetze-sql.ts";
import type { TextAblage } from "./texte-erzeugt.ts";
import { macheTexteErzeugtSql } from "./texte-erzeugt-sql.ts";
import { type FaelligeVorspannfrist, macheVorspannFristenSql, type VorspannFristenSpeicher } from "./vorspann-fristen-sql.ts";
import { macheVorspannZustandSql, type VorspannZustandAblage } from "./vorspann-zustand-sql.ts";

export {
  billThunk,
  elevenLabsHangUpAction,
  erzeugeAbrechnungsverfolgung,
  hangUpAction,
  legeAnrufAuf,
} from "./call-termination.ts";
export { makeCallFinish } from "./call-finish.ts";
export { reattachActiveCall } from "./reattach.ts";
export { erzeugeTexte, pruefeUebersetzung } from "./texte-erzeugen.ts";
export { makeSpeicherTexteErzeugt } from "./texte-erzeugt.ts";
export type { Bestand, Texterzeugung } from "./texte-erzeugen.ts";
export type { ErgebnisseIn } from "./ergebnis-uebersetzen.ts";
export { placeCallHopFristMs } from "./anruf-fristen.ts";
export {
  entwarne,
  makeOutageWatch,
  meldeBetreiberAlarm,
  meldeBetreiberNotiz,
  meldeEinmal,
  meldeVollBefund,
  reportSystematicOutage,
  runAlertChannelSelfTest,
  runOutageRecoverySweep,
  runPlatformHoldEscalationSweep,
} from "./outage-report.ts";
export {
  resolveBootstrapAlertSender,
  sendBootstrapAlertSms,
  sendeVorfall,
} from "./alert-sms.ts";
export { logInboundPath } from "./inbound-path.ts";
export { beendeAnruf } from "./anruf-abschluss.ts";
export { classifySprechpfad, SPRECHPFAD } from "./sprechpfad.ts";
export {
  aeussereRestfristMs,
  EL_BINDING_AFTER_ANSWER_MS,
  EL_BRIDGE_START_DEADLINE_MS,
  EL_RUECKFALL_QUELLE,
  elRueckfallUrl,
  makeInboundBridges,
  umleitenOderAuflegen,
} from "./inbound-bridges.ts";
export {
  ausgehendeRueckfallEntscheidungFuer,
  EL_DIAL_RING_TIMEOUT_S,
  EL_MIN_CONVERSATION_MS,
  elBegruessungslautUrl,
  elFehlersatzDirektiven,
  elUebergabeDirektiven,
  msSeitAnnahme,
  msSeitBindung,
  RUECKFALL_ENTSCHEIDUNG,
  rueckfallEntscheidungFuer,
} from "./inbound-rueckfall.ts";
export { INBOUND_EL_GRUND, vermerkeUebergabeGescheitert } from "./inbound-uebergabe-gescheitert.ts";
export {
  E164_FORMAT_ERROR,
  GATE_ERROR_GRUND,
  leitungsplatzAblehnung,
  makeOutboundGates,
  runOutboundGates,
} from "./outbound-gates.ts";
export {
  elBeinAnchors,
  elRueckfallAnchors,
  incomingAnchors,
  statusAnchors,
  vorspannAnchors,
} from "./webhook-idempotenz.ts";
export { BUDGET_FAILURE_REASON, CAP_FAILURE_REASON } from "../begriffe/eingang.ts";
export { makeCallLifecycle } from "./call-lifecycle.ts";
export { makeFristenLauf, starteFristenTakt } from "./fristen-lauf.ts";
export { macheAnrufAnspruch } from "./anruf-anspruch-sql.ts";
export { macheAnrufende } from "./anrufende-sql.ts";
export {
  ANBIETER,
  AUSGEHEND_JE_KUNDE,
  BEDARF,
  LEITUNGSPLATZ_ENTSCHEIDUNG,
  belegungAus,
  entscheideAus,
  entscheideEingehendAus,
  entscheideWartendeAus,
  ladeGrenzen,
} from "./leitungsplaetze.ts";
export { PLATZART } from "./leitungsplaetze-sql.ts";

type Abhaengigkeiten = Omit<Fristenabhaengigkeiten, "runner"> & { lesend: Laeufer; schreibend: Laeufer };

interface Anrufedaten extends LeitungAuflegenSpeicher, LeitungNachfrageSpeicher {
  faelligeFristen: (anfrage: Fristanfrage) => Promise<(FaelligeFrist | FaelligeVorspannfrist)[]>;
  setzeHoechstdauerFrist: FristenSpeicher["setzeHoechstdauer"];
  setzeGeldFrist: FristenSpeicher["setzeGeld"];
  setzeAbfrageFrist: FristenSpeicher["setzeAbfrage"];
  setzeUebergabeFrist: FristenSpeicher["setzeUebergabe"];
  setzeVorspannFrist: VorspannFristenSpeicher["setze"];
  leereVorspannFrist: VorspannFristenSpeicher["leere"];
  vorspannZustand: VorspannZustandAblage;
  anrufstartMarker: AnrufstartMarker;
  anrufstartFehler: AnrufstartFehlerAblage;
  leitungsplaetze: Leitungsplaetze;
  ausfall: Ausfallmarken;
  texteErzeugt: TextAblage;
  plaetzeUndFristenLoeschen: (client: Verbindung, tenantId: string) => Promise<void>;
}

export function macheAnrufedaten({ lesend, schreibend, besitzLage, schreibeJeAnruf }: Abhaengigkeiten): Anrufedaten {
  const fristen = macheFristenSql({ runner: lesend, besitzLage, schreibeJeAnruf });
  const vorspann = macheVorspannFristenSql({ runner: lesend, schreiber: schreibend });
  const auflegen = macheLeitungAuflegenSql({ runner: lesend, schreiber: schreibend });
  const nachfrage = macheLeitungNachfrageSql({ runner: lesend, schreiber: schreibend });
  return {
    faelligeFristen: (anfrage) => (anfrage.art === "vorspann" ? vorspann.faellige(anfrage) : fristen.faellige(anfrage)),
    setzeHoechstdauerFrist: fristen.setzeHoechstdauer,
    setzeGeldFrist: fristen.setzeGeld,
    setzeAbfrageFrist: fristen.setzeAbfrage,
    setzeUebergabeFrist: fristen.setzeUebergabe,
    setzeVorspannFrist: vorspann.setze,
    leereVorspannFrist: vorspann.leere,
    vorspannZustand: macheVorspannZustandSql({ runner: lesend, schreiber: schreibend }),
    vermerkeAuflegen: auflegen.vermerkeAuflegen,
    faelligeAuflegungen: auflegen.faelligeAuflegungen,
    verschiebeAuflegen: auflegen.verschiebeAuflegen,
    auflegenErledigt: auflegen.auflegenErledigt,
    kundeDerLeitung: auflegen.kundeDerLeitung,
    faelligeNachfragen: nachfrage.faelligeNachfragen,
    vermerkeLeitungLebt: nachfrage.vermerkeLeitungLebt,
    anrufstartMarker: macheAnrufstartMarkerSql(schreibend),
    anrufstartFehler: macheAnrufstartFehlerSql(schreibend),
    leitungsplaetze: macheLeitungsplaetzeSql(schreibend),
    ausfall: macheAusfallSql({ runner: lesend, schreiber: schreibend }),
    texteErzeugt: macheTexteErzeugtSql(lesend),
    plaetzeUndFristenLoeschen,
  };
}

export const anrufedaten = macheAnrufedaten({
  lesend: leseVerbindung,
  schreibend: schreibVerbindung,
  besitzLage,
  schreibeJeAnruf: schreibreihe.schreibeJeAnruf,
});
