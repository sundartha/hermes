import { BRIDGE_STATE, bridgeStateOf, ANRUF_AKTIV, type GespeicherterAnruf } from "../begriffe/eingang.ts";
import { imHintergrund } from "../utils/eingang.ts";

export const EL_BRIDGE_START_DEADLINE_MS = 30000;
export const EL_BINDING_AFTER_ANSWER_MS = 8000;

export const EL_RUECKFALL_PFAD = "/voice/el-rueckfall";
export const EL_RUECKFALL_QUELLE = Object.freeze({ DIAL_ENDE: "dial_ende", FRIST: "frist" });

const FRIST_LAUF = "lauf";
export const LOG_TAG = "el-inbound";

export type Anruf = Pick<
  GespeicherterAnruf,
  | "id"
  | "tenantId"
  | "status"
  | "answeredAt"
  | "provider"
  | "twilioSid"
  | "costProfile"
  | "elFallbackAt"
  | "elevenlabsConversationId"
>;

interface Umleitung {
  call: Anruf | null | undefined;
  rueckfallUrl: string;
}

interface InboundBridges {
  armDeadlines: (callId: string) => void;
  armBindingDeadline: (callId: string) => void;
  clearDeadlines: (callId: string) => void;
  uebergabeDurchLauf: (callId: string) => Promise<void>;
}

export function elRueckfallUrl({ callId, quelle }: { callId: string; quelle: string }): string {
  return `${EL_RUECKFALL_PFAD}?${new URLSearchParams({ callId, quelle }).toString()}`;
}

export function aeussereRestfristMs(call: Anruf, nowMs: number): number {
  const rest = Date.parse(String(call.answeredAt)) + EL_BRIDGE_START_DEADLINE_MS - nowMs;
  return Number.isFinite(rest) ? Math.max(0, rest) : 0;
}

const umleitungFaellig = (call: Anruf | null | undefined): boolean =>
  call?.status === ANRUF_AKTIV && bridgeStateOf(call) === BRIDGE_STATE.WARTET;

export function makeInboundBridges({
  store,
  umleiten,
  now,
  uebernahmeMs = 0,
}: {
  store: {
    getCall: (id: string) => Anruf | null | undefined;
    setzeUebergabeFrist?: (frist: { callId: string; tenantId: string; faelligAt: string | null }) => Promise<unknown>;
    leseCallUngebunden?: (id: string) => Promise<Anruf | null | undefined>;
  };
  umleiten: (umleitung: Umleitung) => unknown;
  now: () => number;
  uebernahmeMs?: number;
}): InboundBridges {
  const meldeFristfehler = (callId: string) => (fehler: unknown) => {
    console.error(`[fristen] Uebergabe-Frist schreiben fehlgeschlagen: ${callId} ${String(fehler)}`);
  };

  function mitAnruf(callId: string, weiter: (call: Anruf | null | undefined) => void): void {
    const gelesen = store.leseCallUngebunden?.(callId);
    if (!gelesen) {
      weiter(store.getCall(callId));
      return;
    }
    imHintergrund(
      () =>
        gelesen.then(weiter, () => {
          weiter(null);
        }),
      meldeFristfehler(callId),
    );
  }

  function leiteUmWennWartend(callId: string, art: string, call: Anruf | null | undefined): unknown {
    if (!umleitungFaellig(call)) return undefined;
    console.log(`[${LOG_TAG}] frist_abgelaufen call=${callId} frist=${art}`);
    return umleiten({ call, rueckfallUrl: elRueckfallUrl({ callId, quelle: EL_RUECKFALL_QUELLE.FRIST }) });
  }

  async function uebergabeDurchLauf(callId: string): Promise<void> {
    const call = store.leseCallUngebunden ? await store.leseCallUngebunden(callId) : store.getCall(callId);
    if ((await leiteUmWennWartend(callId, FRIST_LAUF, call)) === false)
      throw new Error(`Uebergabe weder umgeleitet noch aufgelegt: ${callId}`);
  }

  function schreibeFrist(callId: string, faelligMs: number | null): void {
    mitAnruf(callId, (call) => {
      if (!call) return;
      const faelligAt = faelligMs === null ? null : new Date(faelligMs + uebernahmeMs).toISOString();
      imHintergrund(() => store.setzeUebergabeFrist?.({ callId, tenantId: call.tenantId, faelligAt }), meldeFristfehler(callId));
    });
  }

  function armDeadlines(callId: string): void {
    mitAnruf(callId, (call) => {
      if (call) schreibeFrist(callId, now() + aeussereRestfristMs(call, now()));
    });
  }

  function armBindingDeadline(callId: string): void {
    schreibeFrist(callId, now() + EL_BINDING_AFTER_ANSWER_MS);
  }

  function clearDeadlines(callId: string): void {
    schreibeFrist(callId, null);
  }

  return { armDeadlines, armBindingDeadline, clearDeadlines, uebergabeDurchLauf };
}
