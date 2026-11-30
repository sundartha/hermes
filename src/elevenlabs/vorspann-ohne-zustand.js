import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { beendeAnruf, endeSchreiben } from "../telephony/anruf-abschluss.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/call-control-ereignis.ts";
import { hangUpAction, persistEndWithReason } from "../telephony/call-termination.ts";
import { STAND } from "./vorspann-bruecke.js";
import { meldeVorspannRueckfall } from "./vorspann-erzeugen.js";
import { VORSPANN_WAHL_GRUND } from "./vorspann-pruefung.js";

async function persistEndAufbau({ store, call, logFehler }) {
  try {
    await persistEndWithReason({
      store,
      callId: call.id,
      reason: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT,
      endCall: () => endeSchreiben(call.id, { endstatus: "failed" }, store),
    })();
  } catch (fehler) {
    logFehler("ende", call.id, fehler);
  }
}

const beendeAufbau = ({ voiceControl, store, terminateAndBillCall, billThunk, finishCall, logFehler, call }) =>
  beendeAnruf(
    call,
    {
      ende: () => persistEndAufbau({ store, call, logFehler }),
      auflegen: hangUpAction(voiceControl, call, null),
      beiAuflegefehler: (fehler) => {
        logFehler("nachlauf", call.id, fehler);
      },
    },
    { store, finishCall, terminateAndBillCall, billThunk },
  );

function nachBruecke({ beiAufgelegt, call, ereignis, vomElBein, now }) {
  if (ereignis.ereignis !== CALL_CONTROL_EREIGNIS.AUFGELEGT) return;
  const zustand = { calleeId: call.callControlId, stand: new Map([[STAND.BRUECKE, now()]]), aufgelegt: new Set() };
  return beiAufgelegt({ call, zustand, vomElBein, abgehoben: true });
}

async function nochAktiv({ store, call, logFehler }) {
  try {
    return (await store.leseCallAusDatenbank(call.id))?.status === ANRUF_AKTIV;
  } catch (fehler) {
    logFehler("lesen", call.id, fehler);
    return false;
  }
}

export async function behandleOhneZustand(args) {
  const { call, ereignis, vomElBein } = args;
  const bekannt = vomElBein || ereignis.callControlId === call.callControlId;
  if (!ereignis.ereignis || !ereignis.callControlId || !bekannt || call.status !== ANRUF_AKTIV) return;
  if (!(await nochAktiv(args))) return;
  if (call.bridgedAt) return nachBruecke(args);
  meldeVorspannRueckfall({ callId: call.id, grund: VORSPANN_WAHL_GRUND.ZUSTAND_FEHLT });
  return beendeAufbau(args);
}
