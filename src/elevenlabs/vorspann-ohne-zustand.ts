import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { beendeAnruf } from "../telephony/anruf-abschluss.ts";
import type { Endespeicher } from "../telephony/anruf-abschluss.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/call-control-ereignis.ts";
import { hangUpAction, persistEndWithReason } from "../telephony/call-termination.ts";
import { beanspruchtesEnde } from "../telephony/ende-anspruch.ts";
import type { Anspruchsspeicher } from "../telephony/ende-anspruch.ts";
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
  Anspruchsspeicher &
  Parameters<typeof persistEndWithReason>[0]["store"] & {
    leseCallAusDatenbank: (callId: string) => Promise<{ status?: string } | null | undefined>;
  };

type Abrechnung = Parameters<typeof beendeAnruf> extends [unknown, unknown, infer Wege] ? Wege : never;

type Aufbau = Omit<Abrechnung, "store"> & {
  beiEndefehler?: Parameters<typeof beanspruchtesEnde>[0]["beiEndefehler"];
  voiceControl: Parameters<typeof hangUpAction>[0];
  store: Speicher;
  logFehler: LogFehler;
  call: Anruf;
};

function beendeAufbau({ voiceControl, store, terminateAndBillCall, billThunk, finishCall, beiEndefehler, logFehler, call }: Aufbau): Promise<void> {
  const anspruch = beanspruchtesEnde({
    store,
    callId: call.id,
    endstatus: "failed",
    nurEinmal: true,
    beiEndefehler,
    grund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT,
    auflegen: hangUpAction(voiceControl, call, null),
    beiGewonnen: () => {
      meldeVorspannRueckfall({ callId: call.id, grund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT });
    },
  });
  const ende = async () => {
    try {
      await anspruch.ende();
    } catch (fehler) {
      logFehler("ende", call.id, fehler);
    }
  };
  return beendeAnruf(
    call,
    {
      ende,
      auflegen: anspruch.auflegen,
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
