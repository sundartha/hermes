import { HTTP_OK, HTTP_SERVER_ERROR, ergebnisOderNull, imHintergrund } from "../utils/eingang.ts";
import crypto from "node:crypto";
import { z } from "zod";
import { PROVIDER_WEBHOOK_HARDCUT_MS, nachschlagenBisMs, restfristMs } from "../begriffe/eingang.ts";
import { bisZeitpunkt } from "../store/eingang.js";
import { escapeXml, TS_HEADER } from "../telephony/registry.ts";

interface Anfrage {
  headers?: Record<string, string | string[] | undefined>;
  rawBody?: string | Buffer;
  body?: { CallSid?: unknown; CallStatus?: unknown };
  query?: { callId?: unknown; quelle?: unknown; turnToken?: unknown };
}

interface Antwort {
  status: number;
  contentType?: string | undefined;
  body: string | Buffer;
}

interface Antwortkanal {
  locals: { eingangMs?: number };
  statusCode: number;
  status: (code: number) => unknown;
  type: (contentType: string) => unknown;
  get: (name: string) => string | undefined;
  send: (body: string | Buffer) => unknown;
  on: (ereignis: string, rueckruf: () => void) => unknown;
}

type Weiter = (fehler?: unknown) => unknown;
type Wartende = Promise<Antwort | null>;
type Anker = string[];
type Geheimnis = () => string | undefined;
type Freigeben = (grund: string) => void;
type Bis = <T>(endeMs: number, arbeit: () => Promise<T>) => Promise<T>;

interface Deferred {
  answer: Wartende;
  settle: (answer: Antwort | null) => void;
}

interface Bindung {
  anker: Anker;
  callSid: string;
}

interface Rueckrufe {
  beiSpaeterFreigabe: () => void;
  beiSpaeterFehler: (err: unknown) => void;
}

interface FremdeAnnahme {
  eigen: false;
  kennung: string;
  alterMs: number;
  antwort?: Antwort | null;
}

type Annahme =
  | { eigen: true; kennung: string; antwort?: Antwort | null }
  | FremdeAnnahme
  | { eigen: false; kennung: null; antwort?: Antwort | null };

interface Ablage {
  annehmen: (bindung: Bindung, rueckrufe: Rueckrufe) => Promise<Annahme>;
  lies: (kennung: string, bindung: Bindung) => Promise<{ antwort?: Antwort | null; offen?: boolean } | null>;
  uebernehmen: (kennung: string, bindung: Bindung, rueckrufe: Rueckrufe) => Promise<Annahme>;
  freigeben: (kennung: string, bindung: Bindung) => Promise<unknown>;
  beantworten: (kennung: string, bindung: Bindung, antwort: Antwort) => Promise<unknown>;
}

interface Anruf {
  webhookAnchors?: string[];
  costProfile?: unknown;
}

interface WebhookStore {
  webhookZustellung?: Ablage | null;
  getCall: (id: unknown) => Anruf | null | undefined;
  leseCallUngebunden?: (id: string) => Promise<Anruf | null | undefined>;
  recordWebhookAnchors: (callId: unknown, anchors: Anker) => unknown;
}

interface Zeitgeber {
  jetzt: () => number;
  pause: (ms: number) => Promise<unknown>;
}

interface IdempotenzAbhaengigkeiten extends Zeitgeber {
  store: WebhookStore;
  keepAliveXml: (call: Anruf) => string | Promise<string>;
  elPasswort: Geheimnis;
  stoerungsantwort: (req: Anfrage) => Promise<Antwort>;
}

interface WachParameter {
  weg: string;
  anchorsOf: (req: Anfrage) => Anker | Promise<Anker>;
  seenBefore: (req: Anfrage) => Anruf | null | undefined | Promise<Anruf | null | undefined>;
  lesefehlerAntwort?: (req: Anfrage) => Promise<Antwort>;
  ablage?: Ablage | null;
  geheimnis: Geheimnis;
  bis?: Bis;
}

type Wache = (req: Anfrage, res: Antwortkanal, next: Weiter) => void;
type Waechter = Record<"forIncoming" | "forElRueckfall" | "forElBein" | "forStatus" | "forVorspann", Wache>;

interface Wartebedarf {
  ablage: Ablage | null;
  weg: string;
  angenommen: Annahme | null;
  bindung: Bindung;
}

interface Annahmebedarf extends Omit<Wartebedarf, "angenommen"> {
  bis: Bis;
  nachschlagenBis: number;
}

interface Warten extends Wartebedarf, Zeitgeber {
  bis: Bis;
  nachschlagenBis: number;
  ankunft: number;
}

interface AblageParameter extends Wartebedarf {
  geheimnis: Geheimnis;
  freigeben: Freigeben;
}

interface SendeParameter {
  res: Antwortkanal;
  deferred: Deferred;
  ablegen: (answer: Antwort) => void;
  freigeben: Freigeben;
  verwerfen: () => void;
}

const ANSWER_CACHE_MAX = 200;
const FREMDE_ANNAHME_TAKT_MS = 200;
const KEEPALIVE_CONTENT_TYPE = "text/xml";
const GEHEIMNIS_MARKE = "hermes-el-sip-geheimnis-marke";
const REPLAY_LOG_PREFIX = "[webhook-idempotenz]";
const REPLAY_ART = Object.freeze({
  ANTWORT_WIEDERHOLT: "antwort_wiederholt",
  NEU_VERARBEITET: "neu_verarbeitet",
  KEEPALIVE: "keepalive",
  OHNE_ERKENNUNG: "ohne_erkennung",
  UEBERNOMMEN: "uebernommen",
});

const FREIGABE_GRUND = Object.freeze({
  ABBRUCH: "abbruch",
  ABLEGEN_FEHLGESCHLAGEN: "ablegen_fehlgeschlagen",
  LESEFEHLER: "lesefehler",
  SPAET: "spaet",
});

const REPLAY_GRUND = Object.freeze({ FRIST: "frist", FEHLER: "fehler" });

const ankerTeil = (wert: unknown): string => z.string().catch("").parse(wert);

function envelopeAnchor(req: Anfrage, { callId = "" }: { callId?: string } = {}): string | null {
  const timestamp = ankerTeil(req.headers?.[TS_HEADER]);
  if (!timestamp || !req.rawBody) return null;
  const hash = crypto.createHash("sha256");
  hash.update(`${timestamp}|`);
  if (callId) hash.update(`${callId}|`);
  hash.update(req.rawBody);
  return `e:${hash.digest("hex")}`;
}

export function incomingAnchors(req: Anfrage): Anker {
  const sid = ankerTeil(req.body?.CallSid);
  return sid ? [`in:${sid}`] : [];
}

function queryEreignisAnker(req: Anfrage, ereignis: { praefix: string; unterscheider: unknown }): Anker {
  const { praefix, unterscheider } = ereignis;
  const callId = ankerTeil(req.query?.callId);
  const anchors = callId ? [`${praefix}:${callId}:${ankerTeil(unterscheider)}`] : [];
  const envelope = envelopeAnchor(req);
  return envelope ? [...anchors, envelope] : anchors;
}
export const elRueckfallAnchors = (req: Anfrage): Anker => queryEreignisAnker(req, { praefix: "rk", unterscheider: req.query?.quelle });
export const elBeinAnchors = (req: Anfrage): Anker => queryEreignisAnker(req, { praefix: "eb", unterscheider: req.body?.CallStatus });

export function statusAnchors(req: Anfrage): Anker {
  const envelope = envelopeAnchor(req, { callId: ankerTeil(req.query?.callId) });
  return envelope ? [`s${envelope}`] : [];
}

export function vorspannAnchors(req: Anfrage): Anker {
  const envelope = envelopeAnchor(req, { callId: ankerTeil(req.query?.callId) });
  return envelope ? [`v${envelope}`] : [];
}

function makeDeferredAnswer(): Deferred {
  const { promise, resolve } = Promise.withResolvers<Antwort | null>();
  return { answer: promise, settle: resolve };
}

const answerWithinProviderDeadline = (pending: Wartende): Wartende => ergebnisOderNull(pending, PROVIDER_WEBHOOK_HARDCUT_MS);

function replayAnswer(res: Antwortkanal, answer: Antwort): unknown {
  res.status(answer.status);
  if (answer.contentType) res.type(answer.contentType);
  return res.send(answer.body);
}

function logWiederholung(weg: string, art: string, grund: string | null = null): void {
  const zusatz = grund ? ` grund=${grund}` : "";
  console.log(`${REPLAY_LOG_PREFIX} wiederholte_zustellung weg=${weg} art=${art}${zusatz}`);
}

const logFreigabe = (weg: string, grund: string): void => {
  console.log(`${REPLAY_LOG_PREFIX} annahme_freigegeben weg=${weg} grund=${grund}`);
};

const logOhneErkennung = (weg: string, err: unknown): void => {
  logWiederholung(weg, REPLAY_ART.OHNE_ERKENNUNG, Reflect.get(Object(err), "frist") ? REPLAY_GRUND.FRIST : REPLAY_GRUND.FEHLER);
};

async function versuche<T>(arbeit: () => T | Promise<T>): Promise<{ wert: T } | { fehler: unknown }> {
  try {
    return { wert: await arbeit() };
  } catch (fehler) {
    return { fehler };
  }
}

const LESEFEHLER_PRAEFIX: Record<string, string> = { incoming: "[incoming]" };

const leererServerfehler = (): Promise<Antwort> => Promise.resolve({ status: HTTP_SERVER_ERROR, body: "" });

function meldeLesefehler({ weg, req, err }: { weg: string; req: Anfrage; err: unknown }): void {
  const praefix = LESEFEHLER_PRAEFIX[weg];
  const callId = ankerTeil(req.query?.callId) || "-";
  console.error(praefix, `Anruf lesen fehlgeschlagen (callId=${callId}):`, Reflect.get(Object(err), "message"));
}

interface WartendeParameter {
  pending: Wartende;
  weg: string;
  res: Antwortkanal;
  next: Weiter;
}

async function beantworteWartende({ pending, weg, res, next }: WartendeParameter): Promise<unknown> {
  const answer = await answerWithinProviderDeadline(pending);
  logWiederholung(weg, answer ? REPLAY_ART.ANTWORT_WIEDERHOLT : REPLAY_ART.NEU_VERARBEITET);
  return answer ? replayAnswer(res, answer) : next();
}

const alsText = (body: string | Buffer): string => (Buffer.isBuffer(body) ? body.toString("utf8") : body);

function geheimnisRaus(answer: Antwort, geheimnis: Geheimnis): Antwort {
  const wert = geheimnis();
  if (!wert) return answer;
  return { ...answer, body: alsText(answer.body).split(escapeXml(wert)).join(GEHEIMNIS_MARKE) };
}

function geheimnisEin(antwort: Antwort, geheimnis: Geheimnis): Antwort | null {
  const text = alsText(antwort.body);
  if (!text.includes(GEHEIMNIS_MARKE)) return antwort;
  const wert = geheimnis();
  if (!wert) return null;
  return { ...antwort, body: text.split(GEHEIMNIS_MARKE).join(escapeXml(wert)) };
}

interface LieferParameter {
  deferred: Deferred;
  weg: string;
  res: Antwortkanal;
}

function liefereAusAblage({ deferred, weg, res, antwort }: LieferParameter & { antwort: Antwort }): unknown {
  deferred.settle(antwort);
  logWiederholung(weg, REPLAY_ART.ANTWORT_WIEDERHOLT);
  return replayAnswer(res, antwort);
}

function liefereKeepAlive({ deferred, weg, res, xml }: LieferParameter & { xml: string }): unknown {
  const keepAlive = { status: HTTP_OK, contentType: KEEPALIVE_CONTENT_TYPE, body: xml };
  deferred.settle(keepAlive);
  logWiederholung(weg, REPLAY_ART.KEEPALIVE);
  return replayAnswer(res, keepAlive);
}

const signierterCallSid = (req: Anfrage): string => ankerTeil(req.body?.CallSid);

const spaetFreigabe = (weg: string): Rueckrufe => ({
  beiSpaeterFreigabe: () => {
    logFreigabe(weg, FREIGABE_GRUND.SPAET);
  },
  beiSpaeterFehler: (err: unknown) => {
    logOhneErkennung(weg, err);
  },
});

async function beanspruchen({ ablage, weg, bindung, bis, nachschlagenBis }: Annahmebedarf, zugriff: (rueckrufe: Rueckrufe) => Promise<Annahme>): Promise<Annahme> {
  let aufgegeben = false;
  try {
    return await bis(nachschlagenBis, async () => {
      const angenommen = await zugriff(spaetFreigabe(weg));
      if (aufgegeben) freigabeFuer({ ablage, weg, angenommen, bindung })(FREIGABE_GRUND.SPAET);
      return angenommen;
    });
  } catch (err) {
    aufgegeben = true;
    throw err;
  }
}

async function annehmenOderNull(bedarf: Annahmebedarf): Promise<Annahme | null> {
  const { ablage, weg, bindung } = bedarf;
  if (!ablage) return null;
  try {
    return await beanspruchen(bedarf, (rueckrufe) => ablage.annehmen(bindung, rueckrufe));
  } catch (err) {
    logOhneErkennung(weg, err);
    return null;
  }
}

async function lesenBis(lesung: Zeitgeber & { ablage: Ablage; bis: Bis; kennung: string; bindung: Bindung; ende: number }): Promise<Antwort | null> {
  const { ablage, bis, kennung, bindung, ende, jetzt, pause } = lesung;
  const lesevorgang = bis(ende, () => ablage.lies(kennung, bindung)).catch((err: unknown) => {
    if (restfristMs({ endeMs: ende, jetztMs: jetzt() }) === null) return null;
    throw err;
  });
  const gelesen = await ergebnisOderNull(lesevorgang, ende - jetzt());
  if (!gelesen || gelesen.antwort || !gelesen.offen) return gelesen?.antwort ?? null;
  if (jetzt() + FREMDE_ANNAHME_TAKT_MS >= ende) return null;
  await pause(FREMDE_ANNAHME_TAKT_MS);
  return lesenBis(lesung);
}

async function uebernehmen(warten: Warten & { ablage: Ablage; angenommen: FremdeAnnahme }): Promise<{ angenommen: Annahme; antwort?: Antwort | null | undefined }> {
  const { ablage, weg, angenommen, bindung, ankunft, jetzt } = warten;
  const uebernommen = await beanspruchen(warten, (rueckrufe) => ablage.uebernehmen(angenommen.kennung, bindung, rueckrufe));
  if (uebernommen.eigen) logWiederholung(weg, `${REPLAY_ART.UEBERNOMMEN} warte_ms=${String(jetzt() - ankunft)}`);
  return { angenommen: uebernommen.eigen ? uebernommen : angenommen, antwort: uebernommen.antwort };
}

async function wartenAufFremdeAntwort(warten: Warten): Promise<{ angenommen: Annahme | null; antwort?: Antwort | null | undefined }> {
  const { ablage, bis, weg, angenommen, bindung, jetzt, pause } = warten;
  if (!ablage || angenommen?.eigen !== false || angenommen.antwort || !angenommen.kennung) {
    return { angenommen, antwort: angenommen?.antwort ?? null };
  }
  const ende = jetzt() + PROVIDER_WEBHOOK_HARDCUT_MS - angenommen.alterMs;
  try {
    const gelesen = await lesenBis({ ablage, bis, kennung: angenommen.kennung, bindung, ende, jetzt, pause });
    if (gelesen) return { angenommen, antwort: gelesen };
    return await uebernehmen({ ...warten, ablage, angenommen });
  } catch (err) {
    logOhneErkennung(weg, err);
    return { angenommen, antwort: null };
  }
}

function freigabeFuer({ ablage, weg, angenommen, bindung }: Wartebedarf): Freigeben {
  if (!ablage || !angenommen?.eigen) return () => undefined;
  return (grund: string) => {
    imHintergrund(
      async () => {
        await ablage.freigeben(angenommen.kennung, bindung);
        logFreigabe(weg, grund);
      },
      (err) => {
        logOhneErkennung(weg, err);
      },
    );
  };
}

function antwortAblegen({ ablage, weg, angenommen, bindung, geheimnis, freigeben }: AblageParameter): (answer: Antwort) => void {
  if (angenommen && !angenommen.eigen) logWiederholung(weg, REPLAY_ART.NEU_VERARBEITET);
  if (!ablage || !angenommen?.eigen) return () => undefined;
  return (answer: Antwort) => {
    if (typeof answer.body !== "string" && !Buffer.isBuffer(answer.body)) return;
    const abzulegen = geheimnisRaus(answer, geheimnis);
    imHintergrund(
      () => ablage.beantworten(angenommen.kennung, bindung, abzulegen),
      (err) => {
        logOhneErkennung(weg, err);
        freigeben(FREIGABE_GRUND.ABLEGEN_FEHLGESCHLAGEN);
      },
    );
  };
}

function rememberAnswerOnSend({ res, deferred, ablegen, freigeben, verwerfen }: SendeParameter): void {
  const send = res.send.bind(res);
  let gesendet = false;
  Object.assign(res, {
    send(body: string | Buffer) {
      gesendet = true;
      try {
        const answer = { status: res.statusCode, contentType: res.get("Content-Type"), body };
        deferred.settle(answer);
        ablegen(answer);
      } catch (err) {
        console.error(REPLAY_LOG_PREFIX, Reflect.get(Object(err), "message"));
      }
      return send(body);
    },
  });
  res.on("close", () => {
    deferred.settle(null);
    if (gesendet) return;
    verwerfen();
    freigeben(FREIGABE_GRUND.ABBRUCH);
  });
}

const ohneGemeinsamesEnde: Bis = (_endeMs, arbeit) => arbeit();

export function makeWebhookIdempotenz({ store, keepAliveXml, elPasswort, stoerungsantwort, jetzt, pause }: IdempotenzAbhaengigkeiten): Waechter {
  const deliveries = new Map<string, Wartende>();

  function pendingFor(anchors: Anker): Wartende | null {
    for (const anchor of anchors) {
      const pending = deliveries.get(anchor);
      if (pending) return pending;
    }
    return null;
  }

  function claimAnchors(anchors: Anker, pending: Wartende): void {
    for (const anchor of anchors) deliveries.set(anchor, pending);
    for (const aeltester of deliveries.keys()) {
      if (deliveries.size <= ANSWER_CACHE_MAX) break;
      deliveries.delete(aeltester);
    }
  }

  function releaseAnchors(anchors: Anker, pending: Wartende): void {
    for (const anchor of anchors) if (deliveries.get(anchor) === pending) deliveries.delete(anchor);
  }

  function makeGuard({ weg, anchorsOf, seenBefore, lesefehlerAntwort = leererServerfehler, ablage = null, geheimnis, bis = ohneGemeinsamesEnde }: WachParameter): Wache {
    const antworteAufLesefehler = async (req: Anfrage, err: unknown): Promise<Antwort> => {
      meldeLesefehler({ weg, req, err });
      return lesefehlerAntwort(req);
    };
    const pruefeZustellung = async (req: Anfrage, res: Antwortkanal, next: Weiter): Promise<unknown> => {
      const ankunft = jetzt();
      const gelesenAnker = await versuche(() => anchorsOf(req));
      if ("fehler" in gelesenAnker) return replayAnswer(res, await antworteAufLesefehler(req, gelesenAnker.fehler));
      const anchors = gelesenAnker.wert;
      if (!anchors.length) return next();
      const pending = pendingFor(anchors);
      if (pending) return beantworteWartende({ pending, weg, res, next });
      const deferred = makeDeferredAnswer();
      claimAnchors(anchors, deferred.answer);
      const bindung = { anker: anchors, callSid: signierterCallSid(req) };
      const nachschlagenBis = nachschlagenBisMs(res.locals.eingangMs ?? ankunft);
      const zuerst = await annehmenOderNull({ ablage, weg, bindung, bis, nachschlagenBis });
      const warten = { ablage, bis, nachschlagenBis, weg, angenommen: zuerst, bindung, ankunft, jetzt, pause };
      const { angenommen, antwort: gefunden } = await wartenAufFremdeAntwort(warten);
      const fremdeAntwort = gefunden && geheimnisEin(gefunden, geheimnis);
      if (fremdeAntwort) return liefereAusAblage({ deferred, weg, res, antwort: fremdeAntwort });
      const freigeben = freigabeFuer({ ablage, weg, angenommen, bindung });
      const gelesenBekannt = await versuche(() => bis(nachschlagenBis, async () => seenBefore(req)));
      if ("fehler" in gelesenBekannt) {
        const antwort = await antworteAufLesefehler(req, gelesenBekannt.fehler);
        releaseAnchors(anchors, deferred.answer);
        deferred.settle(antwort);
        freigeben(FREIGABE_GRUND.LESEFEHLER);
        return replayAnswer(res, antwort);
      }
      const known = gelesenBekannt.wert;
      if (known) {
        releaseAnchors(anchors, deferred.answer);
        return liefereKeepAlive({ deferred, weg, res, xml: await keepAliveXml(known) });
      }
      const ablegen = antwortAblegen({ ablage, weg, angenommen, bindung, geheimnis, freigeben });
      const verwerfen = () => {
        if (angenommen?.eigen) releaseAnchors(anchors, deferred.answer);
      };
      rememberAnswerOnSend({ res, deferred, ablegen, freigeben, verwerfen });
      return next();
    };
    return function webhookIdempotenzGuard(req, res, next): void {
      imHintergrund(() => pruefeZustellung(req, res, next), next);
    };
  }

  const leseAnruf = (id: string) => (store.leseCallUngebunden ? store.leseCallUngebunden(id) : store.getCall(id));

  const forIncoming = makeGuard({
    weg: "incoming",
    ablage: store.webhookZustellung ?? null,
    geheimnis: elPasswort,
    anchorsOf: incomingAnchors,
    seenBefore: (req) => leseAnruf(signierterCallSid(req)),
    bis: bisZeitpunkt,
    lesefehlerAntwort: stoerungsantwort,
  });

  const ohneNeustartSchicht = { seenBefore: () => undefined };
  const forElRueckfall = makeGuard({
    weg: "el-rueckfall",
    ablage: store.webhookZustellung ?? null,
    geheimnis: elPasswort,
    anchorsOf: elRueckfallAnchors,
    ...ohneNeustartSchicht,
  });
  const elBeinGuard = { weg: "el-bein", ablage: store.webhookZustellung ?? null, geheimnis: elPasswort, anchorsOf: elBeinAnchors };
  const forElBein = makeGuard({ ...elBeinGuard, ...ohneNeustartSchicht });

  const ereignisGuard = (weg: string, anchorsOf: WachParameter["anchorsOf"]): Wache =>
    makeGuard({ weg, anchorsOf, ablage: store.webhookZustellung ?? null, geheimnis: elPasswort, ...ohneNeustartSchicht });
  const forStatus = ereignisGuard("status", statusAnchors);
  const forVorspann = ereignisGuard("vorspann", vorspannAnchors);

  return { forIncoming, forElRueckfall, forElBein, forStatus, forVorspann };
}
