import type { AnrufZustand } from "../begriffe/anruf-zustand.ts";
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

type Endevermerk = Endeangabe &
  (
    | { nurEinmal?: undefined; nachEnde?: (beendet: BeendetesErgebnis) => unknown }
    | { nurEinmal: boolean; nachEnde?: never }
  );

interface Endeangabe {
  endstatus: AnrufZustand;
  zeitpunkt?: Zeitpunkt | undefined;
  fehlergrund?: string | null;
  grundVorAnspruch?: boolean;
  beiGewonnen?: () => void;
  beiEndefehler?: ((fehler: Endefehler) => void | Promise<void>) | undefined;
  meldeErledigt?: MeldeErledigt | undefined;
  auflegenAusser?: readonly string[] | undefined;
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

export interface Ergebnisspeicher {
  recordProviderCallResult: (callId: string, ergebnis: Anrufergebnis) => unknown;
}

interface Anrufergebnis {
  summary?: string | null | undefined;
  objectiveAchieved: boolean | null | undefined;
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

export function ergebnisSchreiben(callId: string, ergebnis: Anrufergebnis, store: Ergebnisspeicher): unknown {
  return store.recordProviderCallResult(callId, ergebnis);
}

async function zeitpunktAufloesen(zeitpunkt: Zeitpunkt | undefined): Promise<string | undefined> {
  return typeof zeitpunkt === "function" ? zeitpunkt() : zeitpunkt;
}

const mitZeitpunkt = (zeitpunkt: string | undefined) => (zeitpunkt === undefined ? {} : { zeitpunkt });

function vermerkSchritt(call: Anruf, vermerk: Endevermerk, store: Endespeicher): EndeSchritt {
  const { endstatus, zeitpunkt, fehlergrund, auflegenAusser } = vermerk;
  const endCall = async () => await endeSchreiben(call.id, { endstatus, ...mitZeitpunkt(await zeitpunktAufloesen(zeitpunkt)), grund: fehlergrund, auflegenAusser }, store);
  const schreibe: EndeSchritt = fehlergrund === undefined ? endCall : persistEndMitErgebnis({ store, callId: call.id, reason: fehlergrund, endCall });
  const { nachEnde } = vermerk;
  if (!nachEnde) return schreibe;
  return async (): Promise<BeendetesErgebnis> => {
    const beendet = (await schreibe()) ?? undefined;
    await nachEnde(beendet);
    return beendet;
  };
}

interface Endeauftrag {
  call: Anruf;
  ende: Endevermerk;
  auflegen: HangUp | undefined;
  store: Endespeicher;
}

function schritteAus({ call, ende, auflegen, store }: Endeauftrag): { ende: EndeSchritt; auflegen: HangUp } {
  if (ende.nurEinmal === undefined || !store.beendeAnrufEinmal) return { ende: vermerkSchritt(call, ende, store), auflegen };
  const { endstatus, fehlergrund, zeitpunkt, beiGewonnen, beiEndefehler, meldeErledigt, auflegenAusser } = ende;
  const anspruch = beanspruchtesEnde({
    store: { beendeAnrufEinmal: store.beendeAnrufEinmal.bind(store) },
    callId: call.id,
    endstatus,
    grund: fehlergrund ?? null,
    auflegen,
    auflegenAusser,
    nurEinmal: ende.nurEinmal,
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
