import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { beendeAnruf } from "../telephony/anruf-abschluss.ts";
import type { Abschlusswege, Endespeicher } from "../telephony/anruf-abschluss.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/call-control-ereignis.ts";
import { hangUpAction } from "../telephony/call-termination.ts";
import type { Anspruchsspeicher, Endefehler } from "../telephony/ende-anspruch.ts";
import { STAND } from "./vorspann-bruecke.ts";
import type { VorspannZustand } from "./vorspann-bruecke.ts";
import { meldeVorspannRueckfall } from "./vorspann-erzeugen.ts";
import { VORSPANN_WAHL_GRUND } from "./vorspann-pruefung.ts";

interface Anruf {
  id: string;
  tenantId: string;
  status?: string;
  callControlId: string;
  elCallControlId: string;
  provider?: string;
  bridgedAt?: string | null;
}

type LogFehler = (schritt: string, callId: string, fehler: unknown) => void;

interface Ereignis {
  ereignis?: string;
  callControlId?: string;
}

type Speicher = Endespeicher &
  Anspruchsspeicher & {
    leseCallAusDatenbank: (callId: string) => Promise<{ status?: string } | null | undefined>;
  };

type Abrechnung = Abschlusswege<unknown, Speicher>;

type Aufbau = Omit<Abrechnung, "store"> & {
  beiEndefehler?: ((fehler: Endefehler) => void) | undefined;
  voiceControl: Parameters<typeof hangUpAction>[0];
  store: Speicher;
  logFehler: LogFehler;
  call: Anruf;
};

function beendeAufbau({ voiceControl, store, terminateAndBillCall, billThunk, finishCall, beiEndefehler, logFehler, call }: Aufbau): Promise<void> {
  return beendeAnruf(
    call,
    {
      ende: {
        endstatus: "failed",
        fehlergrund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT,
        nurEinmal: true,
        beiEndefehler,
        beiGewonnen: () => {
          meldeVorspannRueckfall({ callId: call.id, grund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT });
        },
        beiSchreibfehler: (fehler) => {
          logFehler("ende", call.id, fehler);
        },
      },
      auflegen: hangUpAction(voiceControl, call, null),
      beiAuflegefehler: (fehler) => {
        logFehler("nachlauf", call.id, fehler);
      },
    },
    { store, finishCall, terminateAndBillCall, billThunk },
  );
}

function nachBruecke({
  beiAufgelegt,
  call,
  ereignis,
  vomElBein,
  now,
}: {
  beiAufgelegt: (auftrag: { call: Anruf; zustand: VorspannZustand; vomElBein: boolean; abgehoben: boolean }) => Promise<void>;
  call: Anruf;
  ereignis: Ereignis;
  vomElBein: boolean;
  now: () => number;
}): Promise<void> | undefined {
  if (ereignis.ereignis !== CALL_CONTROL_EREIGNIS.AUFGELEGT) return;
  const zustand = { calleeId: call.callControlId, stand: new Map([[STAND.BRUECKE, now()]]), aufgelegt: new Set<string>() };
  return beiAufgelegt({ call, zustand, vomElBein, abgehoben: true });
}

async function nochAktiv({ store, call, logFehler }: { store: Speicher; call: Anruf; logFehler: LogFehler }): Promise<boolean> {
  try {
    return (await store.leseCallAusDatenbank(call.id))?.status === ANRUF_AKTIV;
  } catch (fehler) {
    logFehler("lesen", call.id, fehler);
    return false;
  }
}

export async function behandleOhneZustand(args: Aufbau & Parameters<typeof nachBruecke>[0] & { ereignis: Ereignis }): Promise<void> {
  const { call, ereignis, vomElBein } = args;
  const bekannt = vomElBein || ereignis.callControlId === call.callControlId;
  if (!ereignis.ereignis || !ereignis.callControlId || !bekannt || call.status !== ANRUF_AKTIV) return;
  if (!(await nochAktiv(args))) return;
  if (call.bridgedAt) return nachBruecke(args);
  return beendeAufbau(args);
}
