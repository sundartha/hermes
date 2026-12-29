import {
  meldeAuftragBisKlingeln,
  EL_CALL_BINDING_SIP_HEADER,
  elSipZiel,
  NICHT_ABGESPIELT_URSACHE,
  instanzKennung,
  meldeVorspannRueckfall,
  mitInstanz,
  setzeInstanzKennung,
  VORSPANN_ABLAGE_TTL_MS,
  VORSPANN_WAHL_GRUND,
  vorspannZeileTtlMs,
  wahlSperrGrund,
  type Vorspann,
} from "../elevenlabs/registry.ts";
import { fristenEinstellungen } from "../config.ts";
import { abgehobenAtVon, setzeHoechstdauerOderFehler } from "../billing/eingang.ts";
import {
  ANRUF_AKTIV,
  ELEVENLABS_HOECHSTDAUER_S,
  callFailureReason,
  type AnrufZustand,
} from "../begriffe/eingang.ts";
import { VERSAEUMTE_FRIST, WARTESTRECKE, imHintergrund, messeWartezeit, zaehleFristVersaeumt } from "../utils/eingang.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";
import { beendeAnruf } from "./anruf-abschluss.ts";
import { BUDGET_FAILURE_REASON } from "./call-lifecycle.ts";
import { auflegenNachEnde, vermerkeFehlergrund } from "./call-termination.ts";
import { abgehobenUm } from "./elevenlabs-waehlt.ts";
import { EL_DIAL_RING_TIMEOUT_S } from "./inbound-rueckfall.ts";
import type { LeitungAuflegen } from "./leitung-auflegen.ts";
import { INBOUND_EL_GRUND, vermerkeUebergabeGescheitert } from "./inbound-uebergabe-gescheitert.ts";
import { STAND, elBeinVon, makeVorspannBruecke, messeSeit, standAusObjekt, standNachObjekt } from "./vorspann-bruecke.ts";
import { beiVorspannFrist, setzeKlingelfrist, setzeVorspannFristen } from "./vorspann-fristen.ts";
import { behandleOhneZustand } from "./vorspann-ohne-zustand.ts";
import type { Bein, Stand, VorspannZustand } from "./vorspann-bruecke.ts";
import type { Abhaengigkeiten, Anfrage, Annahmefehler, Anruf, Aufgelegt, Auftrag, Beine, Bezug, EreignisAuftrag, Fehlschlag, Konfiguration, LadeZustand, Speicher, Steuerung, TtsAblage, Ursache, VorspannAblauf, Zeile, Zugang, Zustand, ZustandsAblage } from "./vorspann-ablauf-typen.ts";

export const VORSPANN_PFAD = "/voice/vorspann";
export const EL_BEIN_ABFRAGE = Object.freeze({ bein: "el" });

const LOG_TAG = "[el-vorspann]";

const EL_NICHT_ANGENOMMEN = "el_nicht_angenommen";
const KEIN_WERT = "-";

const ursacheText = ({ hangupCause, sipHangupCause, hangupSource }: Ursache) =>
  `hangup_cause=${hangupCause ?? KEIN_WERT} sip_hangup_cause=${sipHangupCause ?? KEIN_WERT} hangup_source=${hangupSource ?? KEIN_WERT}`;

const meldeElBeinAufgelegt = (callId: string, { hangupCause, sipHangupCause, hangupSource }: Ursache) => {
  console.log(mitInstanz(`${LOG_TAG} el_bein_aufgelegt ${ursacheText({ hangupCause, sipHangupCause, hangupSource })} call=${callId}`));
};

const meldeStart = ({ callId, stand, gemeldetAbgehobenUm, abgehobenAt, now }: { callId: string; stand: Stand; gemeldetAbgehobenUm: string | undefined; abgehobenAt: string; now: () => number }) => () => {
  const jetzt = now();
  messeSeit({ callId, messung: "playback_start", bezug: "ms_seit_abheben", stand, seit: STAND.ABGEHOBEN, jetzt });
  messeWartezeit({ strecke: WARTESTRECKE.abhebenBisErstesWort, von: gemeldetAbgehobenUm ?? abgehobenAt, bis: new Date(jetzt).toISOString() });
};

const logFehler = (aktion: string, callId: string, fehler: unknown) => {
  console.error(mitInstanz(`${LOG_TAG} ${aktion} fehlgeschlagen call=${callId}: ${String(Reflect.get(Object(fehler), "message"))}`));
};

const fehlerMelder = (aktion: string, callId: string) => (fehler: unknown) => {
  logFehler(aktion, callId, fehler);
};

function meldeWiedergabeStartFehler(callId: string, fehler: unknown) {
  logFehler("abheben", callId, fehler);
  meldeVorspannRueckfall({ callId, grund: VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT, ursache: NICHT_ABGESPIELT_URSACHE.START_ABGELEHNT });
}


function behandleWiedergabeStartFehler({ call, store, wiedergabe, elWahl }: { call: Bezug; store: Speicher; wiedergabe: PromiseSettledResult<unknown>; elWahl: PromiseSettledResult<unknown> }) {
  if (wiedergabe.status !== "rejected") return;
  meldeWiedergabeStartFehler(call.id, wiedergabe.reason);
  if (elWahl.status === "fulfilled") vermerkeNichtAbgespielt({ call, store });
}

function calleeAnfrage({ call, config }: { call: Anruf; config: Konfiguration }) {
  return {
    connectionId: config.telephony.telnyxCallControlAppId,
    to: call.to,
    from: call.from,
    webhookUrl: `${config.server.publicUrl}${VORSPANN_PFAD}?callId=${call.id}`,
    timeLimitS: call.maxDurationS ?? ELEVENLABS_HOECHSTDAUER_S,
    commandId: `vorspann-${call.id}`,
  };
}

function elBeinAnfrage({ call, config, calleeId, zugang }: { call: Anruf; config: Konfiguration; calleeId: Bein; zugang: Zugang }) {
  const anfrage = calleeAnfrage({ call, config });
  return {
    ...anfrage,
    webhookUrl: `${anfrage.webhookUrl}&${new URLSearchParams(EL_BEIN_ABFRAGE).toString()}`,
    to: elSipZiel(call.from),
    linkTo: calleeId,
    customHeaders: [{ name: EL_CALL_BINDING_SIP_HEADER, value: call.streamToken }],
    sipAuthUsername: zugang.username,
    sipAuthPassword: zugang.password,
    sipTransportProtocol: "TCP",
    timeoutS: EL_DIAL_RING_TIMEOUT_S,
    commandId: `vorspann-${call.id}-el`,
  };
}

async function legeBeinAuf(auflegen: LeitungAuflegen, call: Pick<Bezug, "id" | "tenantId" | "provider">, callControlId: Bein) {
  if (!callControlId) return;
  try {
    await auflegen.legeAuf({ call, leitung: callControlId, weg: "callControl" });
  } catch (fehler) {
    logFehler("auflegen", call.id, fehler);
  }
}

const zustandsRef = (call: Bezug) => ({ tenantId: call.tenantId, callId: call.id });

const zustandVon = (zeile: Zeile | null | undefined): Zustand | null | undefined => zeile && { ...zeile, stand: standAusObjekt(zeile.stand), aufgelegt: new Set(zeile.aufgelegt) };

const speichereZustand = ({ vorspannZustand, call, zustand }: { vorspannZustand: ZustandsAblage; call: Bezug; zustand: VorspannZustand }) =>
  vorspannZustand
    .speichere({ ...zustandsRef(call), stand: standNachObjekt(zustand.stand) })
    .catch(fehlerMelder("zustand", call.id));

async function legeBeinAnspruchsvollAuf({ auflegen, vorspannZustand, call, zustand, bein }: { auflegen: LeitungAuflegen; vorspannZustand: ZustandsAblage; call: Bezug; zustand: VorspannZustand; bein: Bein }) {
  zustand.aufgelegt.add(bein);
  const beansprucht = await vorspannZustand.legeAufgelegtAn({ ...zustandsRef(call), bein }).catch((fehler: unknown) => {
    logFehler("zustand", call.id, fehler);
    return true;
  });
  if (beansprucht) await legeBeinAuf(auflegen, call, bein);
}

async function legeBeideBeineAuf({ call, zustand, auflegen, now, vorspannZustand, store }: Beine & { auflegen: LeitungAuflegen; now: () => number; vorspannZustand: ZustandsAblage; store: Speicher }) {
  zustand.stand.set(STAND.ABGEBROCHEN, now());
  await speichereZustand({ vorspannZustand, call, zustand });
  const callNachAbbruchmarke = await frischOderBisher(store, call);
  const beine = [zustand.calleeId, elBeinVon(callNachAbbruchmarke, zustand)].filter((bein) => bein && !zustand.aufgelegt.has(bein));
  await Promise.all(beine.map((bein) => legeBeinAnspruchsvollAuf({ auflegen, vorspannZustand, call, zustand, bein })));
  await speichereZustand({ vorspannZustand, call, zustand });
}

async function kennungDesElBeins({ call, store, waehle }: { call: Anruf; store: Speicher; waehle: () => ReturnType<Steuerung["dialCallControl"]> }): Promise<string> {
  try {
    const { callControlId } = await waehle();
    if (!callControlId) throw new Error("Der Anbieter hat keine Kennung fuer das EL-Bein geliefert");
    return callControlId;
  } catch (fehler) {
    const { elCallControlId } = await frischOderBisher(store, call);
    if (!elCallControlId) throw fehler;
    logFehler("el-wahlantwort", call.id, fehler);
    return elCallControlId;
  }
}

async function waehleElBein({ call, zustand, steuerung, auflegen, zugang, store, config, vorspannZustand, ladeZustand }: Auftrag & { steuerung: Steuerung; auflegen: LeitungAuflegen; zugang: Zugang; store: Speicher; config: Konfiguration; vorspannZustand: ZustandsAblage; ladeZustand: LadeZustand }) {
  const callControlId = await kennungDesElBeins({ call, store, waehle: () => steuerung.dialCallControl(elBeinAnfrage({ call, config, calleeId: zustand.calleeId, zugang })) });
  const legeAuf = () => legeBeinAnspruchsvollAuf({ auflegen, vorspannZustand, call, zustand, bein: callControlId });
  const wurdeAbgebrochen = async () => (await ladeZustand(call).catch(fehlerMelder("abbruchmarke", call.id)))?.stand.has(STAND.ABGEBROCHEN);
  let gebraucht;
  try {
    const zeile = await store.recordElCallControlId(call.id, callControlId);
    gebraucht = zeile?.status === ANRUF_AKTIV && !(await wurdeAbgebrochen());
  } catch (fehler) {
    await legeAuf();
    throw fehler;
  }
  if (!gebraucht) await legeAuf();
}

async function vermerkeElFehler({ call, store, inboundBridges, now, ohneAnnahme, rueckfall = VORSPANN_WAHL_GRUND.EL_FEHLER, grund = INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT }: Annahmefehler) {
  try {
    if ((await store.leseCall(call.id)).status !== ANRUF_AKTIV) return;
    meldeVorspannRueckfall({ callId: call.id, grund: rueckfall });
    if (ohneAnnahme) zaehleFristVersaeumt(VERSAEUMTE_FRIST.annahme);
    imHintergrund(() => vermerkeUebergabeGescheitert({ callId: call.id, grund, nowMs: now() }, { store, inboundBridges }), fehlerMelder("vermerk", call.id));
  } catch (fehler) {
    logFehler("vermerk", call.id, fehler);
  }
}

async function vermerkeElNichtAngenommen({ ereignis = {}, stand, ...args }: Fehlschlag & { ereignis?: Ursache | undefined; stand: Stand }) {
  meldeElBeinAufgelegt(args.call.id, ereignis);
  await vermerkeElFehler({
    ...args,
    ohneAnnahme: !stand.has(STAND.EL_BEIN),
    rueckfall: EL_NICHT_ANGENOMMEN,
    grund: `${INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT}:${ursacheText(ereignis)} instanz=${instanzKennung()}`,
  });
}

const vermerkeElFrist = (args: Fehlschlag) =>
  vermerkeElFehler({ ...args, ohneAnnahme: true, rueckfall: VORSPANN_WAHL_GRUND.EL_FRIST, grund: VORSPANN_WAHL_GRUND.EL_FRIST });

const vermerkeNichtAbgespielt = ({ call, store }: { call: Pick<Anruf, "id">; store: Speicher }) => {
  const meldeFehler = fehlerMelder("vermerk", call.id);
  imHintergrund(() => vermerkeFehlergrund({ store, callId: call.id, reason: VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT, beiFehler: meldeFehler }), meldeFehler);
};

const meldeNichtAbgespielt = ({ call, store }: { call: Pick<Anruf, "id">; store: Speicher }) => {
  meldeVorspannRueckfall({ callId: call.id, grund: VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT, ursache: NICHT_ABGESPIELT_URSACHE.KEIN_ENDE_EREIGNIS });
  vermerkeNichtAbgespielt({ call, store });
};

interface Annahme {
  call: Anruf;
  calleeId: Bein;
  store: Speicher;
  config: Konfiguration;
  now: () => number;
  beineAuf: () => Promise<unknown>;
  ende: (endeUm: string, fehlergrund: string | null) => Promise<unknown>;
}

async function haltKennungFuerNachfrageFest({ call, calleeId, store }: Pick<Annahme, "call" | "calleeId" | "store">) {
  if (!call.callControlId && calleeId) await store.recordCallControlId(call.id, calleeId);
}

async function hoechstdauerOderUnbekannt({ call, store, config, abgehobenAt }: Pick<Annahme, "call" | "store" | "config"> & { abgehobenAt: string }): Promise<number | null> {
  try {
    return await setzeHoechstdauerOderFehler({ store, minutenJeTarif: config.billing.minutenJeTarif, call, abgehobenAt });
  } catch (fehler) {
    logFehler("hoechstdauer", call.id, fehler);
    return null;
  }
}

async function nimmAbgehobenAn({ call, calleeId, store, config, now, beineAuf, ende }: Annahme): Promise<{ call: Anruf; abgehobenAt: string } | null> {
  try {
    await haltKennungFuerNachfrageFest({ call, calleeId, store });
    const abgehobenAt = abgehobenAtVon(await store.markAnswered(call.id)) ?? new Date(now()).toISOString();
    const dauerS = await hoechstdauerOderUnbekannt({ call, store, config, abgehobenAt });
    if (dauerS) return { call: { ...call, maxDurationS: dauerS }, abgehobenAt };
    await ende(abgehobenAt, dauerS === null ? null : BUDGET_FAILURE_REASON);
  } catch (fehler) {
    logFehler("ereignis", call.id, fehler);
  }
  await beineAuf();
  return null;
}

async function setzeFristenGeschuetzt({ call, store, config, now }: { call: Anruf; store: Speicher; config: Konfiguration; now: () => number }) {
  try {
    await setzeVorspannFristen({ call, store, config, jetzt: now });
    return true;
  } catch (fehler) {
    logFehler("frist", call.id, fehler);
    return false;
  }
}

const beiVorspannFristVon = ({ store, inboundBridges, now, ladeZustand, beineAuf, beiKlingel }: Omit<Fehlschlag, "call"> & { ladeZustand: LadeZustand; beineAuf: (call: Bezug, zustand: VorspannZustand) => unknown; beiKlingel: (callId: string) => Promise<void> }): VorspannAblauf["beiFrist"] => async ({ callId, frist }) => {
  if (frist === "klingel") return beiKlingel(callId);
  const call = await store.leseCall(callId);
  const melde = {
    wiedergabe: () => {
      meldeNichtAbgespielt({ call, store });
    },
    elBein: () => vermerkeElFrist({ call, store, inboundBridges, now }),
  };
  await beiVorspannFrist({ frist, call, ladeZustand, melde, beineAuf: (zustand) => beineAuf(call, zustand) });
};

const schonBeendeteLeitungen = ({ call, zustand, vomElBein, leitungSteht, aufgelegt }: Pick<Aufgelegt, "call" | "zustand" | "vomElBein" | "leitungSteht"> & { aufgelegt: Set<Bein> }) =>
  [leitungSteht ? null : vomElBein ? elBeinVon(call, zustand) : zustand.calleeId, ...aufgelegt].flatMap((bein) => (bein ? [bein] : []));

const endeAngabe = ({ fehlergrund, endStatus, auflegenAuchVerloren, beiEndefehler, meldeErledigt, endeUm, auflegenAusser }: { fehlergrund: string | null; endStatus: AnrufZustand; auflegenAuchVerloren: boolean; beiEndefehler: Abhaengigkeiten["beiEndefehler"]; meldeErledigt: Aufgelegt["meldeErledigt"]; endeUm?: string | undefined; auflegenAusser: readonly string[] }) => ({
  endstatus: endStatus,
  ...(endeUm === undefined ? {} : { zeitpunkt: endeUm }),
  fehlergrund,
  auflegenAuchVerloren,
  beiEndefehler,
  meldeErledigt,
  auflegenAusser,
});

const anderesBeinAuflegen = ({ auflegen, call, zustand, vomElBein, aufgelegt }: { auflegen: LeitungAuflegen; call: Bezug; zustand: VorspannZustand; vomElBein: boolean; aufgelegt: Set<Bein> }) =>
  auflegenNachEnde(call, (mitBeinen) => {
    const bein = vomElBein ? zustand.calleeId : elBeinVon(mitBeinen, zustand);
    if (!bein || aufgelegt.has(bein)) return null;
    return () => legeBeinAuf(auflegen, call, bein);
  });

const elVorBruecke = ({ vomElBein, stand }: { vomElBein: boolean; stand: Stand }) => vomElBein && !stand.has(STAND.BRUECKE) && !stand.has(STAND.ABGEBROCHEN);

const endStatusVon = ({ abgehoben, aufzeichnung }: { abgehoben: boolean | undefined; aufzeichnung: Anruf }): AnrufZustand => (abgehoben && !aufzeichnung.elFallbackAt && !aufzeichnung.failureReason ? "completed" : "failed");

async function pruefeWahl({ call, ausgehendGesperrt }: { call: Anruf; ausgehendGesperrt: Abhaengigkeiten["ausgehendGesperrt"] }) {
  const grund = wahlSperrGrund({ aktiv: call.status === ANRUF_AKTIV, gesperrt: await ausgehendGesperrt() });
  if (grund) meldeVorspannRueckfall({ callId: call.id, grund });
  if (grund === VORSPANN_WAHL_GRUND.GESPERRT)
    throw new Error("Ausgehende Anrufe sind gesperrt (OUTBOUND_FROZEN oder Anrufpause)");
  return { grund };
}

function zeileTtlMs(config: Konfiguration): number {
  const { vorspannKlingelFristMs, vorspannWiedergabeFristMs, bridgeStartDeadlineMs } = config.voice.elevenLabsOutbound;
  return vorspannZeileTtlMs({ klingelFristMs: vorspannKlingelFristMs, wiedergabeFristMs: vorspannWiedergabeFristMs, bridgeStartDeadlineMs, fristenTaktMs: fristenEinstellungen.fristenTaktMs });
}

interface Entnahme {
  vorspannZustand: ZustandsAblage;
  config: Konfiguration;
  now: () => number;
}

async function beiEntnommenerZeile({ vorspannZustand, config, now, call, folge }: Entnahme & { call: Bezug; folge: (entnommen: Required<Pick<Aufgelegt, "aufgelegt" | "legeZurueck">>) => Promise<void> }) {
  const zeile = await vorspannZustand.entnimm(zustandsRef(call));
  if (!zeile) return;
  const legeZurueck = async () => {
    const stand = { ...zeile.stand, ...standNachObjekt(new Map([[STAND.ABGEBROCHEN, now()]])) };
    await vorspannZustand.anlegen({ ...zeile, ...zustandsRef(call), stand, ttlMs: zeileTtlMs(config) }).catch(fehlerMelder("zustand", call.id));
  };
  await folge({ aufgelegt: new Set(zeile.aufgelegt), legeZurueck });
}

async function leseVorEnde({ store, call, legeZurueck }: { store: Speicher; call: Bezug; legeZurueck: Aufgelegt["legeZurueck"] }): Promise<Anruf> {
  try {
    return await store.leseCall(call.id);
  } catch (fehler) {
    await legeZurueck?.();
    throw fehler;
  }
}

const endefehlerMitRueckgabe = (beiEndefehler: Abhaengigkeiten["beiEndefehler"], legeZurueck: Aufgelegt["legeZurueck"]): NonNullable<Abhaengigkeiten["beiEndefehler"]> => async (fehler) => {
  await beiEndefehler?.(fehler);
  await legeZurueck?.();
};

async function beiKlingelfrist({ callId, ladeZustand, store, auflegen, beiAufgelegt, ...entnahme }: Entnahme & { callId: string; ladeZustand: LadeZustand; store: Speicher; auflegen: LeitungAuflegen; beiAufgelegt: (auftrag: Aufgelegt) => Promise<void> }) {
  const call = await store.leseCall(callId);
  const zustand = call.status === ANRUF_AKTIV ? await ladeZustand(call) : undefined;
  if (!zustand || zustand.abgehoben) return;
  await legeBeinAuf(auflegen, call, zustand.calleeId);
  await beiEntnommenerZeile({ ...entnahme, call, folge: ({ legeZurueck }) => beiAufgelegt({ call, zustand, vomElBein: false, abgehoben: false, legeZurueck }) });
}

const setzeKlingelfristGeschuetzt = ({ call, store, config, now, beiFehler }: { call: Anruf; store: Speicher; config: Konfiguration; now: () => number; beiFehler: () => Promise<void> }) =>
  setzeKlingelfrist({ call, store, config, jetzt: now }).catch(async (fehler: unknown) => {
    logFehler("frist", call.id, fehler);
    await beiFehler();
  });

async function haltBeinAufZeileFest({ auflegen, store, call, calleeId }: { auflegen: LeitungAuflegen; store: Speicher; call: Anruf; calleeId: string }) {
  let zeile;
  try {
    zeile = await store.recordCallControlId(call.id, calleeId);
  } catch (fehler) {
    logFehler("kennung", call.id, fehler);
  }
  if (zeile?.status !== ANRUF_AKTIV) imHintergrund(() => legeBeinAuf(auflegen, call, calleeId), fehlerMelder("auflegen", call.id));
}

async function waehleBein({ now, steuerung, auflegen, store, call, token, vorspann, config, ttsStore, vorspannZustand }: { now: () => number; steuerung: Steuerung; auflegen: LeitungAuflegen; store: Speicher; call: Anruf; token: string; vorspann: Extract<Vorspann, { text: string }>; config: Konfiguration; ttsStore: TtsAblage; vorspannZustand: ZustandsAblage }) {
  try {
    await vorspannZustand.anlegen({ ...zustandsRef(call), token, text: vorspann.text, ttlMs: zeileTtlMs(config) });
    const { callControlId } = await steuerung.dialCallControl(calleeAnfrage({ call, config }));
    const gewaehltUm = new Date(now()).toISOString();
    if (!callControlId) throw new Error("Der Anbieter hat keine Kennung fuer das neue Bein geliefert");
    return { callControlId, gewaehltUm };
  } catch (fehler) {
    ttsStore.release(token);
    const zustand = zustandVon(await vorspannZustand.entnimm(zustandsRef(call)));
    if (zustand?.calleeId) await haltBeinAufZeileFest({ auflegen, store, call, calleeId: zustand.calleeId });
    throw fehler;
  }
}

async function verwirfBein({ auflegen, call, callControlId, token, ttsStore, vorspannZustand }: { auflegen: LeitungAuflegen; call: Anruf; callControlId: string; token: string; ttsStore: TtsAblage; vorspannZustand: ZustandsAblage }) {
  ttsStore.release(token);
  await legeBeinAuf(auflegen, call, callControlId);
  await vorspannZustand.loesche(zustandsRef(call));
}

const vermerkeNichtAbgespieltIn = (store: Speicher) => (call: Pick<Anruf, "id">) => {
  vermerkeNichtAbgespielt({ call, store });
};

async function legeLeitungNachEndeAuf({ auflegen, call, ereignis, meldeErledigt }: Pick<Anfrage, "call" | "ereignis" | "meldeErledigt"> & { auflegen: LeitungAuflegen }): Promise<void> {
  if (!ereignis.ereignis || ereignis.ereignis === CALL_CONTROL_EREIGNIS.AUFGELEGT || !ereignis.callControlId) return;
  meldeErledigt?.(true);
  await auflegen.legeAuf({ call, leitung: ereignis.callControlId, weg: "callControl", meldetSichNoch: true }).catch(fehlerMelder("auflegen", call.id));
}

async function merkeLeitung({ vorspannZustand, call, ereignis }: { vorspannZustand: ZustandsAblage; call: Anruf; ereignis: Anfrage["ereignis"] }): Promise<void> {
  try {
    await vorspannZustand.setzeCallee({ ...zustandsRef(call), calleeId: ereignis.callControlId });
  } catch (fehler) {
    logFehler("zustand", call.id, fehler);
    throw fehler;
  }
}

async function mitGemeldetemElBein(store: Speicher, args: Anfrage): Promise<Anfrage> {
  const { call, ereignis, anElAdresse } = args;
  if (!anElAdresse || call.status !== ANRUF_AKTIV || call.elCallControlId || !ereignis.callControlId) return args;
  return { ...args, call: { ...call, ...(await store.recordElCallControlId(call.id, ereignis.callControlId)) } };
}

function behandleNachArt({ args, behandle, auflegen, vorspannZustand, now }: { args: Anfrage; behandle: (args: Anfrage) => Promise<void>; auflegen: LeitungAuflegen; vorspannZustand: ZustandsAblage; now: () => number }) {
  if (args.call.status !== ANRUF_AKTIV && args.ereignis.ereignis !== CALL_CONTROL_EREIGNIS.AUFGELEGT) return legeLeitungNachEndeAuf({ ...args, auflegen });
  if (args.ereignis.ereignis === CALL_CONTROL_EREIGNIS.ANGELEGT) return merkeLeitung({ ...args, vorspannZustand });
  if (args.ereignis.ereignis !== CALL_CONTROL_EREIGNIS.KLINGELT) return behandle(args);
  meldeAuftragBisKlingeln({ ...args, jetzt: now() });
  return undefined;
}

const gelesenOder = <T>(gelesen: Anruf | null, ersatz: T): Anruf | T => gelesen ?? ersatz;

async function frischOderBisher(store: Speicher, call: Bezug): Promise<Bezug> {
  try {
    return gelesenOder(await store.leseCall(call.id), call);
  } catch (fehler) {
    logFehler("lesen", call.id, fehler);
    return call;
  }
}

async function aktuellFuerWahl(store: Speicher, call: Anruf): Promise<Anruf> {
  return gelesenOder(await store.leseCall(call.id), { ...call, status: "cancelled" });
}

export function makeVorspannAblauf({
  voiceControl,
  store,
  config,
  ttsStore,
  vorspannZustand,
  inboundBridges,
  ausgehendGesperrt,
  terminateAndBillCall,
  billThunk,
  finishCall,
  beiEndefehler, now,
  auflegen,
}: Abhaengigkeiten): VorspannAblauf {
  setzeInstanzKennung(config);
  const vermerkeElFehlerFuer = (call: Bezug, ohneAnnahme?: boolean) => vermerkeElFehler({ call, store, inboundBridges, now, ohneAnnahme });
  const legeBeideBeineAufMitUhr = (args: Beine) => legeBeideBeineAuf({ ...args, auflegen, now, vorspannZustand, store });
  const ladeZustand: LadeZustand = async (call) => zustandVon(await vorspannZustand.lade(zustandsRef(call)));
  const klingelfrist = (callId: string) => beiKlingelfrist({ callId, ladeZustand, store, auflegen, beiAufgelegt, vorspannZustand, config, now });

  async function waehle({ call, vorspann }: Parameters<VorspannAblauf["waehle"]>[0]) {
    const steuerung = voiceControl(call.provider);
    const token = await ttsStore.put(vorspann.audio, { bisFreigabe: true, ttlMs: VORSPANN_ABLAGE_TTL_MS });
    const { callControlId, gewaehltUm } = await waehleBein({ now, steuerung, auflegen, store, call, token, vorspann, config, ttsStore, vorspannZustand });
    if ((await store.leseCall(call.id)).status === ANRUF_AKTIV) {
      await vorspannZustand.setzeCallee({ ...zustandsRef(call), calleeId: callControlId });
      await setzeKlingelfristGeschuetzt({ call, store, config, now, beiFehler: () => klingelfrist(call.id) });
    } else await verwirfBein({ auflegen, call, callControlId, token, ttsStore, vorspannZustand });
    return { callControlId, gewaehltUm };
  }

  async function beiAbgehoben({ call: gerufen, zustand, zugang, ereignis, meldeErledigt }: EreignisAuftrag) {
    const gemeldetAbgehobenUm = abgehobenUm(gerufen, ereignis.gemeldetUm);
    if (gerufen.status !== ANRUF_AKTIV || !(await vorspannZustand.beanspruecheAbgehoben(zustandsRef(gerufen)))) return;
    meldeErledigt?.(true);
    const angenommen = await nimmAbgehobenAn({
      call: gerufen, calleeId: zustand.calleeId, store, config, now,
      beineAuf: () => legeBeideBeineAufMitUhr({ call: gerufen, zustand }),
      ende: (endeUm, fehlergrund) => beiAufgelegt({ call: gerufen, zustand, vomElBein: false, leitungSteht: true, abgehoben: true, endeUm, fehlergrund }),
    });
    if (!angenommen) return;
    const { call, abgehobenAt } = angenommen;
    zustand.stand.set(STAND.ABGEHOBEN, now());
    await speichereZustand({ vorspannZustand, call, zustand });
    if (!(await setzeFristenGeschuetzt({ call, store, config, now }))) return legeBeideBeineAufMitUhr({ call, zustand });
    const audioUrl = `${config.server.publicUrl}/voice/tts/${zustand.token}`;
    const steuerung = voiceControl(call.provider);
    const [wiedergabe, elWahl] = await Promise.allSettled([
      steuerung.playbackStart(zustand.calleeId, { audioUrl }).then(meldeStart({ callId: call.id, stand: zustand.stand, gemeldetAbgehobenUm, abgehobenAt, now })),
      waehleElBein({ call, zustand, steuerung, auflegen, zugang, store, config, vorspannZustand, ladeZustand }),
    ]);
    behandleWiedergabeStartFehler({ call, store, wiedergabe, elWahl });
    if (elWahl.status === "rejected") logFehler("el-wahl", call.id, elWahl.reason);
    if (wiedergabe.status === "fulfilled" && elWahl.status === "fulfilled") return;
    if (elWahl.status === "rejected") await vermerkeElFehlerFuer(call, true);
    await legeBeideBeineAufMitUhr({ call, zustand });
  }

  const { beiElAngenommen, beiWiedergabeEnde } = makeVorspannBruecke({
    voiceControl, store, ttsStore, vorspannZustand,
    legeBeideBeineAuf: legeBeideBeineAufMitUhr,
    vermerkeElFehler: vermerkeElFehlerFuer, vermerkeNichtAbgespielt: vermerkeNichtAbgespieltIn(store),
    logFehler, now,
  });

  async function beiAufgelegt({ call, zustand, vomElBein, leitungSteht = false, ereignis, endeUm, abgehoben = zustand.abgehoben, fehlergrund = abgehoben ? null : callFailureReason({ status: "no-answer" }), aufgelegt = zustand.aufgelegt, legeZurueck, meldeErledigt }: Aufgelegt) {
    ttsStore.release(zustand.token);
    if (call.status !== ANRUF_AKTIV) return;
    const elNichtAngenommen = elVorBruecke({ vomElBein, stand: zustand.stand });
    if (elNichtAngenommen) await vermerkeElNichtAngenommen({ call, store, inboundBridges, now, ereignis, stand: zustand.stand });
    const aufzeichnung = await leseVorEnde({ store, call, legeZurueck });
    const traegerAuflegen = anderesBeinAuflegen({ auflegen, call, zustand, vomElBein, aufgelegt });
    await beendeAnruf(call, { ende: endeAngabe({ fehlergrund, endStatus: endStatusVon({ abgehoben, aufzeichnung }), auflegenAuchVerloren: elNichtAngenommen, beiEndefehler: endefehlerMitRueckgabe(beiEndefehler, legeZurueck), meldeErledigt, endeUm, auflegenAusser: schonBeendeteLeitungen({ call, zustand, vomElBein, leitungSteht, aufgelegt }) }), auflegen: traegerAuflegen }, { store, finishCall, terminateAndBillCall, billThunk });
  }

  const BEHANDLER: Readonly<Record<string, (args: EreignisAuftrag) => Promise<void> | undefined>> = Object.freeze({
    [CALL_CONTROL_EREIGNIS.ABGEHOBEN]: (args) => (args.vomElBein ? beiElAngenommen(args) : beiAbgehoben(args)),
    [CALL_CONTROL_EREIGNIS.AUFGELEGT]: (args) => beiEntnommenerZeile({ vorspannZustand, config, now, call: args.call, folge: (entnommen) => beiAufgelegt({ ...args, ...entnommen }) }),
    [CALL_CONTROL_EREIGNIS.WIEDERGABE_ENDE]: (args) => (args.vomElBein ? undefined : beiWiedergabeEnde(args)),
  });

  async function behandle({ call, ereignis, zugang, endeUm, meldeErledigt }: Anfrage) {
    const zustand = await ladeZustand(call).catch((fehler: unknown) => {
      logFehler("ereignis", call.id, fehler);
      throw fehler;
    });
    try {
      const vomElBein = ereignis.callControlId === (zustand ? elBeinVon(call, zustand) : call.elCallControlId);
      if (!zustand) {
        await behandleOhneZustand({ auflegen, store, terminateAndBillCall, billThunk, finishCall, beiEndefehler, beiAufgelegt, legeNachEndeAuf: () => legeLeitungNachEndeAuf({ auflegen, call, ereignis, meldeErledigt }), logFehler, call, ereignis, vomElBein, now, endeUm, meldeErledigt });
        return;
      }
      zustand.calleeId ??= await vorspannZustand.setzeCallee({ ...zustandsRef(call), calleeId: ereignis.callControlId });
      if (!vomElBein && ereignis.callControlId !== zustand.calleeId) return meldeErledigt?.(true);
      await BEHANDLER[ereignis.ereignis]?.({ call, zustand, zugang, ereignis, vomElBein, endeUm, meldeErledigt });
      await speichereZustand({ vorspannZustand, call, zustand });
    } catch (fehler) {
      logFehler("ereignis", call.id, fehler);
      throw fehler;
    }
  }

  return { pruefe: async ({ call }) => pruefeWahl({ call: await aktuellFuerWahl(store, call), ausgehendGesperrt }), waehle, beiFrist: beiVorspannFristVon({ store, inboundBridges, now, ladeZustand, beineAuf: (call, zustand) => legeBeideBeineAufMitUhr({ call, zustand }), beiKlingel: klingelfrist }), behandle: async (args) => behandleNachArt({ args: await mitGemeldetemElBein(store, args), behandle, auflegen, vorspannZustand, now }), gesagterText: (callId, tenantId) => vorspannZustand.leseText({ tenantId, callId }) };
}
