import { cappedEndedAtMs, ELEVENLABS_HOECHSTDAUER_S, endeZwischenBeginnUndJetzt } from "../begriffe/eingang.ts";
import type { AnrufZustand } from "../begriffe/eingang.ts";
import { jetztDatum } from "../utils/eingang.ts";
import { persistEndMitErgebnis } from "./call-termination.ts";
import { beanspruchtesEnde } from "./ende-anspruch.ts";
import type { Anspruchsspeicher, Endefehler, MeldeErledigt } from "./ende-anspruch.ts";
import type { AbrechnungsSchritt, BeendetesErgebnis, EndeSchritt, HangUp, HangUpFehler } from "./call-termination.ts";

interface Anruf {
  id: string;
  status?: string;
}

interface Ende {
  endstatus: AnrufZustand;
  zeitpunkt?: string;
  grund?: string | null | undefined;
  auflegenAusser?: readonly string[] | undefined;
}

interface Endeoptionen {
  grund?: string;
  auflegenAusser?: readonly string[];
}

type Zeitpunkt = string | (() => Promise<string | undefined> | undefined);

interface Endevermerk {
  endstatus: AnrufZustand;
  abgehobenUm?: string;
  zeitpunkt?: Zeitpunkt | undefined;
  fehlergrund?: string | null;
  grundVorAnspruch?: boolean;
  beiGewonnen?: () => void;
  beiEndefehler?: ((fehler: Endefehler) => void | Promise<void>) | undefined;
  meldeErledigt?: MeldeErledigt | undefined;
  auflegenAusser?: readonly string[] | undefined;
  auflegenAuchVerloren?: boolean;
}

interface Abschlussgrund {
  ende: Endevermerk;
  auflegen?: HangUp;
  beiAuflegefehler?: HangUpFehler;
}

export interface Endespeicher<Beendet = BeendetesErgebnis | Promise<BeendetesErgebnis>> {
  endCallRecord: (callId: string, status: AnrufZustand, optionen?: Endeoptionen) => Beendet;
  setCallEndedAt: (callId: string, status: AnrufZustand, zeitpunkt: string) => Beendet;
  beendeAnrufMitGrund?: (callId: string, status: AnrufZustand, ende: { endedAt: string } & Endeoptionen) => Beendet;
  recordFailureReason: (callId: string, grund: string | null) => unknown;
  beendeAnrufEinmal?: Anspruchsspeicher["beendeAnrufEinmal"];
}

interface Abschlussauftrag {
  persistEnd: EndeSchritt;
  hangUp: HangUp;
  bill: AbrechnungsSchritt;
  onHangUpError: HangUpFehler | undefined;
  callId: string;
}

export interface Abschlusswege<Fertig, Speicher> {
  store: Speicher;
  finishCall: Fertig;
  terminateAndBillCall: (auftrag: Abschlussauftrag) => Promise<void>;
  billThunk: (finishCall: Fertig, store: Speicher, callId: string) => AbrechnungsSchritt;
}

export function endeSchreiben<Beendet>(callId: string, { endstatus, zeitpunkt, grund, auflegenAusser }: Ende, store: Endespeicher<Beendet>): Beendet {
  const optionen: Endeoptionen = { ...(grund ? { grund } : {}), ...(auflegenAusser ? { auflegenAusser } : {}) };
  const ohneOptionen = Object.keys(optionen).length === 0;
  if (zeitpunkt === undefined) return ohneOptionen ? store.endCallRecord(callId, endstatus) : store.endCallRecord(callId, endstatus, optionen);
  if (!ohneOptionen && store.beendeAnrufMitGrund) return store.beendeAnrufMitGrund(callId, endstatus, { endedAt: zeitpunkt, ...optionen });
  return store.setCallEndedAt(callId, endstatus, zeitpunkt);
}

interface Anrufzeiten {
  answeredAt?: string | null | undefined;
  startedAt?: string | null | undefined;
  maxDurationS?: number | null | undefined;
}

export function endeUmAus(call: Anrufzeiten, gemeldetUm: string | undefined): string {
  const seit = call.answeredAt ?? call.startedAt;
  const endeUm = seit && gemeldetUm ? endeZwischenBeginnUndJetzt(seit, gemeldetUm) : jetztDatum().toISOString();
  return new Date(cappedEndedAtMs(call, Date.parse(endeUm), ELEVENLABS_HOECHSTDAUER_S)).toISOString();
}

async function zeitpunktAufloesen(zeitpunkt: Zeitpunkt | undefined): Promise<string | undefined> {
  return typeof zeitpunkt === "function" ? zeitpunkt() : zeitpunkt;
}

const mitZeitpunkt = (zeitpunkt: string | undefined) => (zeitpunkt === undefined ? {} : { zeitpunkt });

function vermerkSchritt(call: Anruf, vermerk: Endevermerk, store: Endespeicher): EndeSchritt {
  const { endstatus, zeitpunkt, fehlergrund, auflegenAusser } = vermerk;
  const endCall = async () => await endeSchreiben(call.id, { endstatus, ...mitZeitpunkt(await zeitpunktAufloesen(zeitpunkt)), grund: fehlergrund, auflegenAusser }, store);
  return fehlergrund === undefined ? endCall : persistEndMitErgebnis({ store, callId: call.id, reason: fehlergrund, endCall });
}

interface Endeauftrag {
  call: Anruf;
  ende: Endevermerk;
  auflegen: HangUp | undefined;
  store: Endespeicher;
}

function schritteAus({ call, ende, auflegen, store }: Endeauftrag): { ende: EndeSchritt; auflegen: HangUp } {
  if (!store.beendeAnrufEinmal) return { ende: vermerkSchritt(call, ende, store), auflegen };
  const { endstatus, fehlergrund, zeitpunkt, abgehobenUm, beiGewonnen, beiEndefehler, meldeErledigt, auflegenAusser, auflegenAuchVerloren = false } = ende;
  const anspruch = beanspruchtesEnde({
    store: { beendeAnrufEinmal: store.beendeAnrufEinmal.bind(store) },
    callId: call.id,
    endstatus,
    grund: fehlergrund ?? null,
    auflegen,
    auflegenAusser,
    abgehobenUm,
    auflegenAuchVerloren,
    meldeErledigt,
    ...(zeitpunkt === undefined ? {} : { zeitpunkt: () => zeitpunktAufloesen(zeitpunkt) }),
    ...(beiGewonnen ? { beiGewonnen } : {}),
    ...(beiEndefehler ? { beiEndefehler } : {}),
  });
  if (typeof fehlergrund !== "string" || !ende.grundVorAnspruch) return anspruch;
  return { ende: persistEndMitErgebnis({ store, callId: call.id, reason: fehlergrund, endCall: anspruch.ende }), auflegen: anspruch.auflegen };
}

export async function beendeAnruf<Fertig, Speicher extends Endespeicher>(
  call: Anruf,
  grund: Abschlussgrund,
  wege: Abschlusswege<Fertig, Speicher> | { store: Speicher },
): Promise<void> {
  const { ende, auflegen } = schritteAus({ call, ende: grund.ende, auflegen: grund.auflegen, store: wege.store });
  if (!("terminateAndBillCall" in wege)) {
    await ende();
    return;
  }
  await wege.terminateAndBillCall({
    persistEnd: ende,
    hangUp: auflegen,
    bill: wege.billThunk(wege.finishCall, wege.store, call.id),
    onHangUpError: grund.beiAuflegefehler,
    callId: call.id,
  });
}
