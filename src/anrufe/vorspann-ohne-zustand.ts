import { ANRUF_AKTIV, type GespeicherterAnruf } from "../begriffe/eingang.ts";
import { beendeAnruf } from "./anruf-abschluss.ts";
import type { Abschlusswege, Endespeicher } from "./anruf-abschluss.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";
import { auflegenNachEnde, hangUpAction } from "./call-termination.ts";
import type { Abrechnungsspeicher, FinishCall } from "./call-termination.ts";
import type { Anspruchsspeicher, Endefehler, MeldeErledigt } from "./ende-anspruch.ts";
import { STAND } from "./vorspann-bruecke.ts";
import type { VorspannZustand } from "./vorspann-bruecke.ts";
import { meldeVorspannRueckfall, VORSPANN_WAHL_GRUND } from "../elevenlabs/registry.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "status" | "callControlId" | "elCallControlId" | "provider" | "bridgedAt">;

type LogFehler = (schritt: string, callId: string, fehler: unknown) => void;

interface Ereignis {
  ereignis?: string;
  callControlId?: string | null;
}

type Speicher = Endespeicher &
  Abrechnungsspeicher &
  Anspruchsspeicher & {
    leseCallAusDatenbank: (callId: string) => Promise<Pick<GespeicherterAnruf, "status"> | null | undefined>;
  };

type Abrechnung = Abschlusswege<FinishCall, Speicher>;

type Aufbau = Omit<Abrechnung, "store"> & {
  beiEndefehler?: ((fehler: Endefehler) => void | Promise<void>) | undefined;
  auflegen: Parameters<typeof hangUpAction>[0];
  store: Speicher;
  logFehler: LogFehler;
  call: Anruf;
  endeUm?: string | undefined;
  meldeErledigt?: MeldeErledigt | undefined;
};

function beendeAufbau({ auflegen, store, terminateAndBillCall, billThunk, finishCall, beiEndefehler, logFehler, call, endeUm, meldeErledigt }: Aufbau): Promise<void> {
  return beendeAnruf(
    call,
    {
      ende: {
        endstatus: "failed",
        ...(endeUm === undefined ? {} : { zeitpunkt: endeUm }),
        fehlergrund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT,
        auflegenAusser: [],
        beiEndefehler,
        meldeErledigt,
        beiGewonnen: () => {
          meldeVorspannRueckfall({ callId: call.id, grund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT });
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
  meldeErledigt,
}: {
  beiAufgelegt: (auftrag: { call: Anruf; zustand: VorspannZustand; vomElBein: boolean; abgehoben: boolean; endeUm?: string | undefined; meldeErledigt?: MeldeErledigt | undefined }) => Promise<void>;
  call: Anruf;
  ereignis: Ereignis;
  vomElBein: boolean;
  now: () => number;
  endeUm?: string | undefined;
  meldeErledigt?: MeldeErledigt | undefined;
}): Promise<void> | undefined {
  if (ereignis.ereignis !== CALL_CONTROL_EREIGNIS.AUFGELEGT) return;
  const zustand = { calleeId: call.callControlId, stand: new Map([[STAND.BRUECKE, now()]]), aufgelegt: new Set<string>() };
  return beiAufgelegt({ call, zustand, vomElBein, abgehoben: true, endeUm, meldeErledigt });
}

function erledigtFallsFremd({ call, meldeErledigt }: Pick<Aufbau, "call" | "meldeErledigt">): void {
  if (call.callControlId) meldeErledigt?.(true);
}

export async function behandleOhneZustand(args: Aufbau & Parameters<typeof nachBruecke>[0] & { ereignis: Ereignis; legeNachEndeAuf: () => Promise<void> }): Promise<void> {
  const { call, ereignis, vomElBein } = args;
  if (!ereignis.ereignis || !ereignis.callControlId || call.status !== ANRUF_AKTIV) return;
  const status = (await args.store.leseCallAusDatenbank(call.id))?.status;
  if (!status) return;
  if (status !== ANRUF_AKTIV) return args.legeNachEndeAuf();
  if (!vomElBein && ereignis.callControlId !== call.callControlId) {
    erledigtFallsFremd(args);
    return;
  }
  if (call.bridgedAt) return nachBruecke(args);
  return beendeAufbau(args);
}
