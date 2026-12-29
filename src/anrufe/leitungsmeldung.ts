import { leitungsendeAusgang } from "../begriffe/eingang.ts";
import { abgehobenAtVon, setzeHoechstdauerOderFehler } from "../billing/eingang.ts";
import type { HoechstdauerSpeicher } from "../billing/eingang.ts";
import type { MinutenJeTarif } from "../config.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";
import { jetztDatum, messeWartezeit, WARTESTRECKE } from "../utils/eingang.ts";
import { beendeAnruf, endeUmAus } from "./anruf-abschluss.ts";
import type { Abschlusswege, Endespeicher } from "./anruf-abschluss.ts";
import { BUDGET_FAILURE_REASON } from "./call-lifecycle.ts";
import { abgehobenUm, folgeDerLeitungsmeldung, standVon } from "./elevenlabs-waehlt.ts";
import type { Anruf, Folge, Leitungsmeldung } from "./elevenlabs-waehlt.ts";
import { AuflegenNichtVermerkt, type LeitungAuflegen } from "./leitung-auflegen.ts";

interface Zuordnung {
  callId: string | null;
  beauftragtUm: string | null;
}

export interface Leitungsspeicher extends HoechstdauerSpeicher {
  anrufstartMarker: {
    ordneLeitungZu: (meldung: { leitung: string; von?: string | undefined; an?: string | undefined; gemeldetUm?: string | undefined }) => Promise<Zuordnung>;
  };
  markAnswered: (callId: string, abgehobenUm?: string) => unknown;
}

type MeldungMitLeitung = Leitungsmeldung & { callControlId: string };

interface Meldungswege {
  config: { billing: { minutenJeTarif: MinutenJeTarif } };
  auflegen: LeitungAuflegen;
  elevenLabsWaehlt: boolean;
  leseCall: (callId: string) => Anruf | null | undefined | Promise<Anruf | null | undefined>;
}

export async function beendeNachAuflegen<Fertig, Speicher extends Endespeicher>(
  call: Omit<Anruf, "status" | "tenantId" | "minutenfaktor">,
  meldung: MeldungMitLeitung,
  wege: Abschlusswege<Fertig, Speicher>,
): Promise<void> {
  const { callControlId: leitung, gemeldetUm, hangupCause, sipHangupCause } = meldung;
  const ausgang = leitungsendeAusgang({ abgehoben: Boolean(call.answeredAt), hangupCause, sipHangupCause });
  if (!ausgang) throw new Error(`Auflegen vor dem Abheben gemeldet call=${call.id}`);
  await beendeAnruf({ id: call.id }, { ende: { ...ausgang, zeitpunkt: endeUmAus(call, gemeldetUm), auflegenAusser: [leitung] } }, wege);
}

async function legeBeendetenAuf(auflegen: LeitungAuflegen, call: Anruf, leitung: string): Promise<void> {
  try {
    await auflegen.legeAuf({ call, leitung, weg: "callControl", meldetSichNoch: true });
  } catch (fehler) {
    if (fehler instanceof AuflegenNichtVermerkt) throw fehler;
    console.warn(`[auflegen] Auflegen fehlgeschlagen, wird wiederholt leitung=${leitung} call=${call.id}:`, fehler);
  }
}

async function beginneGespraech<Fertig, Speicher extends Leitungsspeicher & Endespeicher>(
  call: Anruf,
  { leitung, gemeldetUm }: { leitung: string; gemeldetUm: string | undefined },
  wege: Abschlusswege<Fertig, Speicher> & Meldungswege,
): Promise<void> {
  const { store, auflegen, config } = wege;
  const markiert = await store.markAnswered(call.id, abgehobenUm(call, gemeldetUm));
  if (call.maxDurationS) return;
  const abgehobenAt = call.answeredAt ?? abgehobenAtVon(markiert) ?? jetztDatum().toISOString();
  const dauerS = await setzeHoechstdauerOderFehler({ store, minutenJeTarif: config.billing.minutenJeTarif, call, abgehobenAt });
  if (dauerS > 0) return;
  await beendeAnruf(
    { id: call.id },
    {
      ende: { endstatus: "completed", fehlergrund: BUDGET_FAILURE_REASON, zeitpunkt: abgehobenAt, auflegenAusser: [] },
      auflegen: () => auflegen.legeAuf({ call, leitung, weg: "callControl" }),
    },
    wege,
  );
}

async function verarbeite<Fertig, Speicher extends Leitungsspeicher & Endespeicher>(
  call: Anruf,
  meldung: MeldungMitLeitung,
  wege: Abschlusswege<Fertig, Speicher> & Meldungswege,
): Promise<void> {
  if (meldung.ereignis === CALL_CONTROL_EREIGNIS.ABGEHOBEN) await beginneGespraech(call, { leitung: meldung.callControlId, gemeldetUm: meldung.gemeldetUm }, wege);
  if (meldung.ereignis === CALL_CONTROL_EREIGNIS.AUFGELEGT) await beendeNachAuflegen(call, meldung, wege);
}

export async function verarbeiteLeitungsmeldung<Fertig, Speicher extends Leitungsspeicher & Endespeicher>(
  wege: Abschlusswege<Fertig, Speicher> & Meldungswege,
  meldung: Leitungsmeldung,
): Promise<{ callId: string | null; folge: Folge }> {
  const { store, auflegen, elevenLabsWaehlt, leseCall } = wege;
  const { ereignis, callControlId: leitung, von, an, gemeldetUm, gewaehltUm } = meldung;
  if (!ereignis || !leitung) return { callId: null, folge: "uebergehen" };
  const { callId, beauftragtUm } = await store.anrufstartMarker.ordneLeitungZu({ leitung, von, an, gemeldetUm });
  if (beauftragtUm) messeWartezeit({ strecke: WARTESTRECKE.auftragBisGewaehlt, von: beauftragtUm, bis: gewaehltUm });
  const call = callId ? await leseCall(callId) : null;
  const folge = folgeDerLeitungsmeldung({ anruf: standVon(call), elevenLabsWaehlt, ereignis });
  if (folge === "verarbeiten" && call) await verarbeite(call, { ...meldung, callControlId: leitung }, wege);
  if (folge === "auflegen") await (call ? legeBeendetenAuf(auflegen, call, leitung) : auflegen.legeUnbekannteAuf(leitung));
  if (folge === "auflegen-erledigt") await auflegen.bestaetige(leitung);
  return { callId, folge };
}
