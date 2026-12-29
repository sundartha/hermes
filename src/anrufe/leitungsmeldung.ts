import { leitungsendeAusgang } from "../begriffe/eingang.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";
import { beendeAnruf, endeUmAus } from "./anruf-abschluss.ts";
import type { Abschlusswege, Endespeicher } from "./anruf-abschluss.ts";
import { abgehobenUm, folgeDerLeitungsmeldung, standVon } from "./elevenlabs-waehlt.ts";
import type { Anruf, Folge, Leitungsmeldung } from "./elevenlabs-waehlt.ts";
import { AuflegenNichtVermerkt, type LeitungAuflegen } from "./leitung-auflegen.ts";

export interface Leitungsspeicher {
  anrufstartMarker: {
    ordneLeitungZu: (meldung: { leitung: string; von?: string | undefined; an?: string | undefined; gemeldetUm?: string | undefined }) => Promise<string | null>;
  };
  markAnswered: (callId: string, abgehobenUm?: string) => unknown;
}

interface Meldungswege {
  auflegen: LeitungAuflegen;
  elevenLabsWaehlt: boolean;
  leseCall: (callId: string) => Anruf | null | undefined | Promise<Anruf | null | undefined>;
}

export async function beendeNachAuflegen<Fertig, Speicher extends Endespeicher>(
  call: Omit<Anruf, "status" | "tenantId">,
  meldung: Leitungsmeldung,
  wege: Abschlusswege<Fertig, Speicher>,
): Promise<void> {
  const { callControlId: leitung, gemeldetUm, hangupCause, sipHangupCause } = meldung;
  const ausgang = leitungsendeAusgang({ abgehoben: Boolean(call.answeredAt), hangupCause, sipHangupCause });
  if (!ausgang) throw new Error(`Auflegen vor dem Abheben gemeldet call=${call.id}`);
  await beendeAnruf({ id: call.id }, { ende: { ...ausgang, zeitpunkt: endeUmAus(call, gemeldetUm), auflegenAusser: leitung ? [leitung] : [] } }, wege);
}

async function legeBeendetenAuf(auflegen: LeitungAuflegen, call: Anruf, leitung: string): Promise<void> {
  try {
    await auflegen.legeAuf({ call, leitung, weg: "callControl", meldetSichNoch: true });
  } catch (fehler) {
    if (fehler instanceof AuflegenNichtVermerkt) throw fehler;
    console.warn(`[auflegen] Auflegen fehlgeschlagen, wird wiederholt leitung=${leitung} call=${call.id}:`, fehler);
  }
}

async function verarbeite<Fertig, Speicher extends Leitungsspeicher & Endespeicher>(
  call: Anruf,
  meldung: Leitungsmeldung,
  wege: Abschlusswege<Fertig, Speicher>,
): Promise<void> {
  if (meldung.ereignis === CALL_CONTROL_EREIGNIS.ABGEHOBEN) await wege.store.markAnswered(call.id, abgehobenUm(call, meldung.gemeldetUm));
  if (meldung.ereignis === CALL_CONTROL_EREIGNIS.AUFGELEGT) await beendeNachAuflegen(call, meldung, wege);
}

export async function verarbeiteLeitungsmeldung<Fertig, Speicher extends Leitungsspeicher & Endespeicher>(
  wege: Abschlusswege<Fertig, Speicher> & Meldungswege,
  meldung: Leitungsmeldung,
): Promise<{ callId: string | null; folge: Folge }> {
  const { store, auflegen, elevenLabsWaehlt, leseCall } = wege;
  const { ereignis, callControlId: leitung, von, an, gemeldetUm } = meldung;
  if (!ereignis || !leitung) return { callId: null, folge: "uebergehen" };
  const callId = await store.anrufstartMarker.ordneLeitungZu({ leitung, von, an, gemeldetUm });
  const call = callId ? await leseCall(callId) : null;
  const folge = folgeDerLeitungsmeldung({ anruf: standVon(call), elevenLabsWaehlt, ereignis });
  if (folge === "verarbeiten" && call) await verarbeite(call, meldung, wege);
  if (folge === "auflegen") await (call ? legeBeendetenAuf(auflegen, call, leitung) : auflegen.legeUnbekannteAuf(leitung));
  if (folge === "auflegen-erledigt") await auflegen.bestaetige(leitung);
  return { callId, folge };
}
