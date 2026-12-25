import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { beendeAnruf } from "./anruf-abschluss.ts";
import type { Abschlusswege, Endespeicher } from "./anruf-abschluss.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";
import { auflegenNachEnde, hangUpAction } from "./call-termination.ts";
import type { Anspruchsspeicher, Endefehler } from "./ende-anspruch.ts";
import { STAND } from "./vorspann-bruecke.ts";
import type { VorspannZustand } from "./vorspann-bruecke.ts";
import { meldeVorspannRueckfall, VORSPANN_WAHL_GRUND } from "../elevenlabs/registry.ts";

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
  auflegen: Parameters<typeof hangUpAction>[0];
  store: Speicher;
  logFehler: LogFehler;
  call: Anruf;
  endeUm?: string | undefined;
};

function beendeAufbau({ auflegen, store, terminateAndBillCall, billThunk, finishCall, beiEndefehler, logFehler, call, endeUm }: Aufbau): Promise<void> {
  return beendeAnruf(
    call,
    {
      ende: {
        endstatus: "failed",
        ...(endeUm === undefined ? {} : { zeitpunkt: endeUm }),
        fehlergrund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT,
        nurEinmal: true,
        beiEndefehler,
        beiGewonnen: () => {
          meldeVorspannRueckfall({ callId: call.id, grund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT });
        },
        beiSchreibfehler: (fehler) => {
          logFehler("ende", call.id, fehler);
          if (endeUm !== undefined) throw fehler;
        },
      },
      auflegen: auflegenNachEnde(call, (mitBeinen) => hangUpAction(auflegen, mitBeinen, null)),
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
  endeUm,
}: {
  beiAufgelegt: (auftrag: { call: Anruf; zustand: VorspannZustand; vomElBein: boolean; abgehoben: boolean; endeUm?: string | undefined }) => Promise<void>;
  call: Anruf;
  ereignis: Ereignis;
  vomElBein: boolean;
  now: () => number;
  endeUm?: string | undefined;
}): Promise<void> | undefined {
  if (ereignis.ereignis !== CALL_CONTROL_EREIGNIS.AUFGELEGT) return;
  const zustand = { calleeId: call.callControlId, stand: new Map([[STAND.BRUECKE, now()]]), aufgelegt: new Set<string>() };
  return beiAufgelegt({ call, zustand, vomElBein, abgehoben: true, endeUm });
}

async function lesbarerStatus({ store, call, logFehler }: { store: Speicher; call: Anruf; logFehler: LogFehler }): Promise<string | undefined> {
  try {
    return (await store.leseCallAusDatenbank(call.id))?.status;
  } catch (fehler) {
    logFehler("lesen", call.id, fehler);
    return undefined;
  }
}

export async function behandleOhneZustand(args: Aufbau & Parameters<typeof nachBruecke>[0] & { ereignis: Ereignis; legeNachEndeAuf: () => Promise<void> }): Promise<void> {
  const { call, ereignis, vomElBein } = args;
  if (!ereignis.ereignis || !ereignis.callControlId || call.status !== ANRUF_AKTIV) return;
  const status = await lesbarerStatus(args);
  if (!status) return;
  if (status !== ANRUF_AKTIV) return args.legeNachEndeAuf();
  if (!vomElBein && ereignis.callControlId !== call.callControlId) return;
  if (call.bridgedAt) return nachBruecke(args);
  return beendeAufbau(args);
}
