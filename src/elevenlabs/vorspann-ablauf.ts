import { meldeAuftragBisKlingeln } from "./anrufstart-messung.ts";
import { fristenEinstellungen } from "../config.ts";
import { maxDurationSOf } from "../call-duration.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { callFailureReason } from "../telephony/failure-reason.ts";
import { VERSAEUMTE_FRIST, zaehleFristVersaeumt } from "../utils/betriebsmessung.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/call-control-ereignis.ts";
import { beendeAnruf, endeSchreiben } from "../telephony/anruf-abschluss.ts";
import { hangUpForCall, persistEndWithReason } from "../telephony/call-termination.ts";
import { EL_DIAL_RING_TIMEOUT_S } from "./inbound-rueckfall.ts";
import { INBOUND_EL_GRUND, vermerkeUebergabeGescheitert } from "./inbound-uebergabe-gescheitert.ts";
import { EL_CALL_BINDING_SIP_HEADER, elSipZiel } from "./inbound-sip-uri.ts";
import { STAND, elBeinVon, makeVorspannBruecke, messeSeit, standAusObjekt, standNachObjekt } from "./vorspann-bruecke.ts";
import { NICHT_ABGESPIELT_URSACHE, instanzKennung, meldeVorspannRueckfall, mitInstanz, setzeInstanzKennung } from "./vorspann-erzeugen.ts";
import { VORSPANN_ABLAGE_TTL_MS, VORSPANN_WAHL_GRUND, vorspannZeileTtlMs, wahlSperrGrund } from "./vorspann-pruefung.ts";
import { beiVorspannFrist, setzeKlingelfrist, setzeVorspannFristen } from "./vorspann-fristen.ts";
import { behandleOhneZustand } from "./vorspann-ohne-zustand.ts";
import type { HangUp } from "../telephony/call-termination.ts";
import type { Bein, VorspannBruecke, VorspannZustand } from "./vorspann-bruecke.ts";
import type {
  Anruf,
  Zustand,
  Zeile,
  Zugang,
  Bezug,
  Steuerung,
  Ursache,
  Speicher,
  Konfiguration,
  TtsAblage,
  ZustandsRef,
  ZustandsAblage,
  Uebergabe,
  Ergebnisabruf,
  Abhaengigkeiten,
  Fehlschlag,
  Annahmefehler,
  Auftrag,
  Beine,
  EreignisAuftrag,
  Aufgelegt,
  Anfrage,
  LadeZustand,
  VorspannAblauf,
} from "./vorspann-ablauf-typen.ts";

export const VORSPANN_PFAD = "/voice/vorspann";

const LOG_TAG = "[el-vorspann]";

const EL_NICHT_ANGENOMMEN = "el_nicht_angenommen";
const KEIN_WERT = "-";

const ursacheText = ({ hangupCause, sipHangupCause, hangupSource }: Ursache): string =>
  `hangup_cause=${hangupCause ?? KEIN_WERT} sip_hangup_cause=${sipHangupCause ?? KEIN_WERT} hangup_source=${hangupSource ?? KEIN_WERT}`;

const meldeElBeinAufgelegt = (callId: string, { hangupCause, sipHangupCause, hangupSource }: Ursache): void => {
  console.log(mitInstanz(`${LOG_TAG} el_bein_aufgelegt ${ursacheText({ hangupCause, sipHangupCause, hangupSource })} call=${callId}`));
};

const meldeStart = (callId: string, stand: Zustand["stand"], now: () => number) => (): void => {
  messeSeit({ callId, messung: "playback_start", bezug: "ms_seit_abheben", stand, seit: STAND.ABGEHOBEN, jetzt: now() });
};

const logFehler = (aktion: string, callId: string, fehler: unknown): void => {
  console.error(mitInstanz(`${LOG_TAG} ${aktion} fehlgeschlagen call=${callId}: ${String(Reflect.get(Object(fehler), "message"))}`));
};

const fehlerMelder = (aktion: string, callId: string) => (fehler: unknown): void => {
  logFehler(aktion, callId, fehler);
};

function meldeWiedergabeStartFehler(callId: string, fehler: unknown): void {
  logFehler("abheben", callId, fehler);
  meldeVorspannRueckfall({ callId, grund: VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT, ursache: NICHT_ABGESPIELT_URSACHE.START_ABGELEHNT });
}


function behandleWiedergabeStartFehler({
  call,
  store,
  wiedergabe,
  elWahl,
}: {
  call: Anruf;
  store: Speicher;
  wiedergabe: PromiseSettledResult<unknown>;
  elWahl: PromiseSettledResult<unknown>;
}): void {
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
    timeLimitS: maxDurationSOf(call),
    commandId: `vorspann-${call.id}`,
  };
}

function elBeinAnfrage({ call, config, calleeId, zugang }: { call: Anruf; config: Konfiguration; calleeId: Bein; zugang: Zugang }) {
  return {
    ...calleeAnfrage({ call, config }),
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

async function legeBeinAuf(steuerung: Pick<Steuerung, "endCallViaCallControl">, callId: string, callControlId: Bein): Promise<boolean> {
  try {
    await steuerung.endCallViaCallControl(callControlId);
    return true;
  } catch (fehler) {
    logFehler("auflegen", callId, fehler);
    return false;
  }
}

const zustandsRef = (call: Bezug): ZustandsRef => ({ tenantId: call.tenantId, callId: call.id });

const zustandVon = (zeile: Zeile | null | undefined): Zustand | null | undefined => zeile && { ...zeile, stand: standAusObjekt(zeile.stand), aufgelegt: new Set(zeile.aufgelegt) };

const speichereZustand = ({ vorspannZustand, call, zustand }: Pick<Beine, "call" | "zustand"> & { vorspannZustand: ZustandsAblage }): Promise<unknown> =>
  vorspannZustand
    .speichere({ ...zustandsRef(call), stand: standNachObjekt(zustand.stand) })
    .catch(fehlerMelder("zustand", call.id));

const aendereAufgelegt = (
  aenderung: "legeAufgelegtAn" | "nimmAufgelegtWeg",
  { vorspannZustand, call, bein }: { vorspannZustand: ZustandsAblage; call: Bezug; bein: Bein },
): Promise<unknown> =>
  vorspannZustand[aenderung]({ ...zustandsRef(call), bein }).catch(fehlerMelder("zustand", call.id));

async function legeBeideBeineAuf({
  call,
  zustand,
  steuerung,
  now,
  vorspannZustand,
}: Beine & { now: () => number; vorspannZustand: ZustandsAblage }): Promise<void> {
  zustand.stand.set(STAND.ABGEBROCHEN, now());
  const beine = [zustand.calleeId, elBeinVon(call, zustand)].filter(Boolean);
  await speichereZustand({ vorspannZustand, call, zustand });
  await Promise.all(
    beine.map(async (bein) => {
      zustand.aufgelegt.add(bein);
      await aendereAufgelegt("legeAufgelegtAn", { vorspannZustand, call, bein });
      if (await legeBeinAuf(steuerung, call.id, bein)) return;
      zustand.aufgelegt.delete(bein);
      await aendereAufgelegt("nimmAufgelegtWeg", { vorspannZustand, call, bein });
    }),
  );
  await speichereZustand({ vorspannZustand, call, zustand });
}

function speichereElBein(callId: string, store: Speicher): void {
  try {
    store.save();
  } catch (fehler) {
    logFehler("el-bein-speichern", callId, fehler);
  }
}

async function waehleElBein({
  call,
  zustand,
  steuerung,
  zugang,
  store,
  config,
}: Auftrag & { steuerung: Steuerung; zugang: Zugang; store: Speicher; config: Konfiguration }): Promise<void> {
  const { callControlId } = await steuerung.dialCallControl(elBeinAnfrage({ call, config, calleeId: zustand.calleeId, zugang }));
  if (!callControlId) throw new Error("Der Anbieter hat keine Kennung fuer das EL-Bein geliefert");
  const aufzeichnung = await store.leseCall(call.id);
  aufzeichnung.elCallControlId = callControlId;
  speichereElBein(call.id, store);
  if (aufzeichnung.status !== ANRUF_AKTIV) await legeBeinAuf(steuerung, call.id, callControlId);
}

async function vermerkeElFehler({ call, store, inboundBridges, now, ohneAnnahme, rueckfall = VORSPANN_WAHL_GRUND.EL_FEHLER, grund = INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT }: Annahmefehler): Promise<void> {
  try {
    if ((await store.leseCall(call.id)).status !== ANRUF_AKTIV) return;
    meldeVorspannRueckfall({ callId: call.id, grund: rueckfall });
    if (ohneAnnahme) zaehleFristVersaeumt(VERSAEUMTE_FRIST.annahme);
    vermerkeUebergabeGescheitert({ callId: call.id, grund, nowMs: now() }, { store, inboundBridges });
  } catch (fehler) {
    logFehler("vermerk", call.id, fehler);
  }
}

async function vermerkeElNichtAngenommen({
  ereignis = {},
  stand,
  ...args
}: Fehlschlag & { ereignis?: Ursache | undefined; stand: Zustand["stand"] }): Promise<void> {
  meldeElBeinAufgelegt(args.call.id, ereignis);
  await vermerkeElFehler({
    ...args,
    ohneAnnahme: !stand.has(STAND.EL_BEIN),
    rueckfall: EL_NICHT_ANGENOMMEN,
    grund: `${INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT}:${ursacheText(ereignis)} instanz=${instanzKennung()}`,
  });
}

const vermerkeElFrist = (args: Fehlschlag): Promise<void> =>
  vermerkeElFehler({ ...args, ohneAnnahme: true, rueckfall: VORSPANN_WAHL_GRUND.EL_FRIST, grund: VORSPANN_WAHL_GRUND.EL_FRIST });

const vermerkeNichtAbgespielt = ({ call, store }: { call: Bezug; store: Speicher }): void => {
  try {
    store.recordFailureReason(call.id, VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT);
  } catch (fehler) {
    logFehler("vermerk", call.id, fehler);
  }
};

const meldeNichtAbgespielt = ({ call, store }: { call: Bezug; store: Speicher }): void => {
  meldeVorspannRueckfall({ callId: call.id, grund: VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT, ursache: NICHT_ABGESPIELT_URSACHE.KEIN_ENDE_EREIGNIS });
  vermerkeNichtAbgespielt({ call, store });
};

async function setzeFristenGeschuetzt({
  call,
  store,
  config,
  now,
}: {
  call: Anruf;
  store: Speicher;
  config: Konfiguration;
  now: () => number;
}): Promise<boolean> {
  try {
    await setzeVorspannFristen({ call, store, config, jetzt: now });
    return true;
  } catch (fehler) {
    logFehler("frist", call.id, fehler);
    return false;
  }
}

const beiVorspannFristVon = ({
  store,
  inboundBridges,
  now,
  ladeZustand,
  beineAuf,
  beiKlingel,
}: {
  store: Speicher;
  inboundBridges: Uebergabe;
  now: () => number;
  ladeZustand: LadeZustand;
  beineAuf: (call: Anruf, zustand: VorspannZustand) => unknown;
  beiKlingel: (callId: string) => Promise<void>;
}): VorspannAblauf["beiFrist"] => async ({ callId, frist }) => {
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

const protokolliereFehler = (callId: string, aktion: string, schritt: () => Promise<void>) => async (): Promise<void> => {
  try {
    await schritt();
  } catch (fehler) {
    logFehler(aktion, callId, fehler);
  }
};

const persistEndGeschuetzt = ({
  store,
  call,
  abgehoben,
  endStatus,
}: {
  store: Speicher;
  call: Bezug;
  abgehoben: boolean | undefined;
  endStatus: "completed" | "failed";
}): (() => Promise<void>) =>
  protokolliereFehler(
    call.id,
    "ende",
    persistEndWithReason({
      store,
      callId: call.id,
      reason: abgehoben ? null : callFailureReason({ status: "no-answer" }),
      endCall: () => endeSchreiben(call.id, { endstatus: endStatus }, store),
    }),
  );

const auflegenFuer = ({
  warBereitsGebunden,
  aufzeichnung,
  traegerAuflegen,
  awaitAndPersistInboundElResult,
}: {
  warBereitsGebunden: boolean;
  aufzeichnung: Anruf;
  traegerAuflegen: HangUp;
  awaitAndPersistInboundElResult: Ergebnisabruf;
}): HangUp =>
  warBereitsGebunden ? hangUpForCall({ call: aufzeichnung, hangUp: traegerAuflegen, awaitAndPersistInboundElResult }) : traegerAuflegen;

const elVorBruecke = ({ vomElBein, stand }: { vomElBein: boolean; stand: Zustand["stand"] }): boolean => vomElBein && !stand.has(STAND.BRUECKE) && !stand.has(STAND.ABGEBROCHEN);

const endStatusVon = ({ abgehoben, aufzeichnung }: { abgehoben: boolean | undefined; aufzeichnung: Anruf }): "completed" | "failed" => (abgehoben && !aufzeichnung.elFallbackAt && !aufzeichnung.failureReason ? "completed" : "failed");

async function pruefeWahl({ call, ausgehendGesperrt }: { call: Anruf; ausgehendGesperrt: Abhaengigkeiten["ausgehendGesperrt"] }): Promise<{ grund: string | null }> {
  const grund = wahlSperrGrund({ aktiv: call.status === ANRUF_AKTIV, gesperrt: await ausgehendGesperrt() });
  if (grund) meldeVorspannRueckfall({ callId: call.id, grund });
  if (grund === VORSPANN_WAHL_GRUND.GESPERRT)
    throw new Error("Ausgehende Anrufe sind gesperrt (OUTBOUND_FROZEN oder Anrufpause)");
  return { grund };
}

async function beiKlingelfrist({
  callId,
  ladeZustand,
  store,
  voiceControl,
  beiAufgelegt,
  vorspannZustand,
}: {
  callId: string;
  ladeZustand: LadeZustand;
  store: Speicher;
  voiceControl: Abhaengigkeiten["voiceControl"];
  beiAufgelegt: (auftrag: Aufgelegt) => Promise<void>;
  vorspannZustand: ZustandsAblage;
}): Promise<void> {
  const call = await store.leseCall(callId);
  const zustand = call.status === ANRUF_AKTIV ? await ladeZustand(call) : undefined;
  if (!zustand || zustand.abgehoben) return;
  await legeBeinAuf(voiceControl(call.provider), callId, zustand.calleeId);
  if (!(await vorspannZustand.entnimm(zustandsRef(call)))) return;
  await beiAufgelegt({ call, zustand, vomElBein: false, abgehoben: false });
}

async function beiEntnommenerZeile({
  vorspannZustand,
  call,
  folge,
}: {
  vorspannZustand: ZustandsAblage;
  call: Bezug;
  folge: (aufgelegt: Set<string>) => Promise<void>;
}): Promise<void> {
  const zeile = await vorspannZustand.entnimm(zustandsRef(call));
  if (zeile) await folge(new Set(zeile.aufgelegt));
}

const setzeKlingelfristGeschuetzt = ({
  call,
  store,
  config,
  now,
  beiFehler,
}: {
  call: Anruf;
  store: Speicher;
  config: Konfiguration;
  now: () => number;
  beiFehler: () => Promise<void>;
}): Promise<unknown> =>
  setzeKlingelfrist({ call, store, config, jetzt: now }).catch(async (fehler: unknown) => {
    logFehler("frist", call.id, fehler);
    await beiFehler();
  });

async function waehleBein({
  steuerung,
  call,
  token,
  vorspann,
  config,
  ttsStore,
  vorspannZustand,
}: {
  steuerung: Steuerung;
  call: Anruf;
  token: string;
  vorspann: { text: string };
  config: Konfiguration;
  ttsStore: TtsAblage;
  vorspannZustand: ZustandsAblage;
}): Promise<string> {
  try {
    const { vorspannKlingelFristMs, vorspannWiedergabeFristMs, bridgeStartDeadlineMs } = config.voice.elevenLabsOutbound;
    const ttlMs = vorspannZeileTtlMs({ klingelFristMs: vorspannKlingelFristMs, wiedergabeFristMs: vorspannWiedergabeFristMs, bridgeStartDeadlineMs, fristenTaktMs: fristenEinstellungen.fristenTaktMs });
    await vorspannZustand.anlegen({ ...zustandsRef(call), token, text: vorspann.text, ttlMs });
    const { callControlId } = await steuerung.dialCallControl(calleeAnfrage({ call, config }));
    if (!callControlId) throw new Error("Der Anbieter hat keine Kennung fuer das neue Bein geliefert");
    return callControlId;
  } catch (fehler) {
    ttsStore.release(token);
    await vorspannZustand.loesche(zustandsRef(call));
    throw fehler;
  }
}

async function verwirfBein({
  steuerung,
  call,
  callControlId,
  token,
  ttsStore,
  vorspannZustand,
}: {
  steuerung: Steuerung;
  call: Anruf;
  callControlId: string;
  token: string;
  ttsStore: TtsAblage;
  vorspannZustand: ZustandsAblage;
}): Promise<void> {
  ttsStore.release(token);
  await legeBeinAuf(steuerung, call.id, callControlId);
  await vorspannZustand.loesche(zustandsRef(call));
}

const vermerkeNichtAbgespieltIn = (store: Speicher) => (call: Bezug): void => {
  vermerkeNichtAbgespielt({ call, store });
};

function behandleNachArt({ args, behandle, now }: { args: Anfrage; behandle: (anfrage: Anfrage) => Promise<void>; now: () => number }): Promise<void> | undefined {
  if (args.ereignis.ereignis !== CALL_CONTROL_EREIGNIS.KLINGELT) return behandle(args);
  meldeAuftragBisKlingeln({ ...args, jetzt: now() });
  return undefined;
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
  awaitAndPersistInboundElResult,
  billThunk,
  finishCall,
  now,
}: Abhaengigkeiten): VorspannAblauf {
  setzeInstanzKennung(config);
  const vermerkeElFehlerFuer = (call: Bezug, ohneAnnahme?: boolean) => vermerkeElFehler({ call, store, inboundBridges, now, ohneAnnahme });
  const legeBeideBeineAufMitUhr = (args: Beine) => legeBeideBeineAuf({ ...args, now, vorspannZustand });
  const beineAufFuer = (call: Bezug, zustand: VorspannZustand) => legeBeideBeineAufMitUhr({ call, zustand, steuerung: voiceControl(call.provider) });
  const ladeZustand = async (call: Bezug) => zustandVon(await vorspannZustand.lade(zustandsRef(call)));

  async function waehle({ call, vorspann }: Parameters<VorspannAblauf["waehle"]>[0]) {
    const steuerung = voiceControl(call.provider);
    const token = await ttsStore.put(vorspann.audio, { bisFreigabe: true, ttlMs: VORSPANN_ABLAGE_TTL_MS });
    const callControlId = await waehleBein({ steuerung, call, token, vorspann, config, ttsStore, vorspannZustand });
    if ((await store.leseCall(call.id)).status === ANRUF_AKTIV) {
      await vorspannZustand.setzeCallee({ ...zustandsRef(call), calleeId: callControlId });
      await setzeKlingelfristGeschuetzt({ call, store, config, now, beiFehler: () => beiKlingelfrist({ callId: call.id, ladeZustand, store, voiceControl, beiAufgelegt, vorspannZustand }) });
    } else await verwirfBein({ steuerung, call, callControlId, token, ttsStore, vorspannZustand });
    return { callControlId };
  }

  async function beiAbgehoben({ call, zustand, zugang }: Auftrag & { zugang: Zugang }): Promise<void> {
    if (call.status !== ANRUF_AKTIV || !(await vorspannZustand.beanspruecheAbgehoben(zustandsRef(call)))) return;
    try {
      await store.markAnswered(call.id);
      store.save();
    } catch (fehler) {
      logFehler("ereignis", call.id, fehler);
      return legeBeideBeineAufMitUhr({ call, zustand, steuerung: voiceControl(call.provider) });
    }
    zustand.stand.set(STAND.ABGEHOBEN, now());
    await speichereZustand({ vorspannZustand, call, zustand });
    if (!(await setzeFristenGeschuetzt({ call, store, config, now }))) return legeBeideBeineAufMitUhr({ call, zustand, steuerung: voiceControl(call.provider) });
    const audioUrl = `${config.server.publicUrl}/voice/tts/${zustand.token}`;
    const steuerung = voiceControl(call.provider);
    const [wiedergabe, elWahl] = await Promise.allSettled([
      steuerung.playbackStart(zustand.calleeId, { audioUrl }).then(meldeStart(call.id, zustand.stand, now)),
      waehleElBein({ call, zustand, steuerung, zugang, store, config }),
    ]);
    behandleWiedergabeStartFehler({ call, store, wiedergabe, elWahl });
    if (elWahl.status === "rejected") logFehler("el-wahl", call.id, elWahl.reason);
    if (wiedergabe.status === "fulfilled" && elWahl.status === "fulfilled") return;
    if (elWahl.status === "rejected") await vermerkeElFehlerFuer(call, true);
    await legeBeideBeineAufMitUhr({ call, zustand, steuerung });
  }

  const { beiElAngenommen, beiWiedergabeEnde }: VorspannBruecke = makeVorspannBruecke({
    voiceControl, store, ttsStore, vorspannZustand,
    legeBeideBeineAuf: legeBeideBeineAufMitUhr,
    vermerkeElFehler: vermerkeElFehlerFuer, vermerkeNichtAbgespielt: vermerkeNichtAbgespieltIn(store),
    logFehler, now,
  });

  async function beiAufgelegt({ call, zustand, vomElBein, ereignis, abgehoben = zustand.abgehoben, aufgelegt = zustand.aufgelegt }: Aufgelegt): Promise<void> {
    ttsStore.release(zustand.token);
    if (call.status !== ANRUF_AKTIV) return;
    if (elVorBruecke({ vomElBein, stand: zustand.stand })) await vermerkeElNichtAngenommen({ call, store, inboundBridges, now, ereignis, stand: zustand.stand });
    const andereBeinId = vomElBein ? zustand.calleeId : elBeinVon(call, zustand);
    const nochOffen = andereBeinId && !aufgelegt.has(andereBeinId);
    const aufzeichnung = await store.leseCall(call.id);
    const warBereitsGebunden = Boolean(aufzeichnung.bridgedAt), traegerAuflegen = nochOffen ? () => legeBeinAuf(voiceControl(call.provider), call.id, andereBeinId) : null;
    const ende = persistEndGeschuetzt({ store, call, abgehoben, endStatus: endStatusVon({ abgehoben, aufzeichnung }) });
    const auflegen = auflegenFuer({ warBereitsGebunden, aufzeichnung, traegerAuflegen, awaitAndPersistInboundElResult });
    const beiAuflegefehler = fehlerMelder("nachlauf", call.id);
    await beendeAnruf(call, { ende, auflegen, beiAuflegefehler }, { store, finishCall, terminateAndBillCall, billThunk });
    if (!warBereitsGebunden) void awaitAndPersistInboundElResult(call.id).catch(beiAuflegefehler);
  }

  const BEHANDLER: Readonly<Record<string, (args: EreignisAuftrag) => Promise<void> | undefined>> = Object.freeze({
    [CALL_CONTROL_EREIGNIS.ABGEHOBEN]: (args) => (args.vomElBein ? beiElAngenommen(args) : beiAbgehoben(args)),
    [CALL_CONTROL_EREIGNIS.AUFGELEGT]: (args) => beiEntnommenerZeile({ vorspannZustand, call: args.call, folge: (aufgelegt) => beiAufgelegt({ ...args, aufgelegt }) }),
    [CALL_CONTROL_EREIGNIS.WIEDERGABE_ENDE]: (args) => (args.vomElBein ? undefined : beiWiedergabeEnde(args)),
  });

  async function behandle({ call, ereignis, zugang, nachLesen }: Anfrage): Promise<void> {
    const zustand = await ladeZustand(call).catch((fehler: unknown) => {
      logFehler("ereignis", call.id, fehler);
      throw fehler;
    });
    nachLesen?.();
    try {
      const vomElBein = ereignis.callControlId === (zustand ? elBeinVon(call, zustand) : call.elCallControlId);
      if (!zustand) {
        await behandleOhneZustand({ voiceControl, store, terminateAndBillCall, billThunk, finishCall, beiAufgelegt, logFehler, call, ereignis, vomElBein, now });
        return;
      }
      zustand.calleeId ??= await vorspannZustand.setzeCallee({ ...zustandsRef(call), calleeId: ereignis.callControlId });
      if (!vomElBein && ereignis.callControlId !== zustand.calleeId) return;
      await BEHANDLER[ereignis.ereignis]?.({ call, zustand, zugang, ereignis, vomElBein });
      await speichereZustand({ vorspannZustand, call, zustand });
    } catch (fehler) {
      logFehler("ereignis", call.id, fehler);
    }
  }

  return { pruefe: ({ call }) => pruefeWahl({ call, ausgehendGesperrt }), waehle, beiFrist: beiVorspannFristVon({ store, inboundBridges, now, ladeZustand, beineAuf: beineAufFuer, beiKlingel: (callId) => beiKlingelfrist({ callId, ladeZustand, store, voiceControl, beiAufgelegt, vorspannZustand }) }), behandle: (args) => behandleNachArt({ args, behandle, now }), gesagterText: (callId, tenantId) => vorspannZustand.leseText({ tenantId, callId }) };
}
