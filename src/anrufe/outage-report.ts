import {
  AT_CAPACITY,
  NOT_PLACED,
  meldetAlsNichtGestartet,
  BRIDGE_STATE,
  bridgeStateOf,
  istOutboundElProfil,
  NUMBER_HOLD_REASON,
} from "../begriffe/eingang.ts";
import { outageBucket, outageWindow, beurteileAusfall, alarmZeile, meldeErlaubt, OUTAGE_VERDICT } from "./outage-detection.ts";
import type { AusfallFenster, Zaehlweise } from "./outage-detection.ts";
import { AUSFALL_KLASSE, INBOUND_EL_OUTAGE_CODE, OUTBOUND_EL_OUTAGE_CODE } from "./outage-classes.ts";
import { sendeVorfall } from "./alert-sms.ts";
import { jetztMs } from "../utils/eingang.ts";

type Speicher = unknown;
type Audit = (event: string, actor: null, detail: string) => unknown;

interface Marker {
  code: string;
  closedAt: string | null;
  lastAttemptAt?: string | null;
  reportedAt?: string | null;
}

interface Anruf {
  direction?: string | undefined;
  failureReason?: string | null | undefined;
  endedAt: string;
  tenantId?: string | undefined;
  status?: unknown;
  costProfile?: unknown;
  answeredAt?: string | null | undefined;
  elFallbackAt?: unknown;
  elevenlabsConversationId?: unknown;
}

interface Nummer {
  id: string;
  tenantId: string;
}

export interface AlarmConfig {
  billing: {
    betterstackAlertUrl: string;
    outageAlertWindowMs: number;
    outageAlertMinFailures: number;
    outageAlertMinAttempts: number;
    outageAlertFailSharePercent: number;
    outageAlertDebounceMs: number;
    outageAlertRetryMs: number;
    inboundOutageAlertWindowMs: number;
    inboundOutageAlertMinFailures: number;
    inboundOutageAlertMinAttempts: number;
    inboundOutageAlertFailSharePercent: number;
    outageAlertSelfTestIntervalMs: number;
    platformHoldEscalationMaxAgeMs: number;
  };
}

interface EinmalMarker {
  lastAttemptAt: string;
  reportedAt?: string | null;
}

type Handler = (kontext: Kontext & { schwellen: Schwellen }) => Promise<void>;

type Schwellen = ReturnType<(typeof AUSFALL_KLASSE)[keyof typeof AUSFALL_KLASSE]["schwellen"]>;
type Ausfallklasse = (typeof AUSFALL_KLASSE)[keyof typeof AUSFALL_KLASSE];

interface Bereiche {
  ausfall: {
    alarmVersendet: (auftrag: { code: string; nowMs: number; channels: string[] }) => Promise<unknown>;
    offenerMarker: (auftrag: { code: string }) => Promise<Marker | null | undefined>;
    markerSchliessen: (auftrag: { code: string; nowMs: number }) => Promise<unknown>;
    notizClaimen: (auftrag: { code: string; nowMs: number }) => Promise<unknown>;
    sendeplatzReserviert: (auftrag: { bucket: string; nowMs: number }) => Promise<boolean>;
    sendeplatzReservieren: (auftrag: {
      bucket: string;
      nowMs: number;
      frei: (marker: Marker | null | undefined) => boolean;
    }) => Promise<boolean>;
    urteilClaimen: (auftrag: {
      bucket: string;
      nowMs: number;
      windowMs: number;
      beurteile: (eingabe: { calls: Anruf[]; marker: Marker | null | undefined }) => { urteil: string; zahlen: AusfallFenster };
      istAlarm: (ergebnis: { urteil: string }) => boolean;
    }) => Promise<{ urteil: string; zahlen: AusfallFenster }>;
    offeneMarkerListe: () => Promise<Marker[]>;
    anrufeImFenster: (fenster: { nowMs: number; windowMs: number }) => Promise<Anruf[]>;
    selbsttestClaimen: (auftrag: {
      bucket: string;
      nowMs: number;
      faellig: (marker: Marker | null | undefined) => boolean;
    }) => Promise<boolean>;
    holdEskalationClaimen: (auftrag: {
      bucket: string;
      nowMs: number;
      frei: (marker: EinmalMarker | null | undefined) => boolean;
    }) => Promise<boolean>;
    holdKandidaten: (auftrag: { nowMs: number; maxAgeMs: number }) => Promise<Nummer[]>;
  };
}

interface Meldung {
  store: Speicher;
  config: AlarmConfig;
  audit: Audit;
  messaging?: unknown;
  mailer?: unknown;
  bucket: string;
  aktion: string;
  zeile: string;
  nowMs: number;
}

interface Sweep {
  store: Speicher;
  config: AlarmConfig;
  audit: Audit;
  messaging?: unknown;
  mailer?: unknown;
  nowMs?: number;
  holdInZustellung?: Set<string>;
  entwarnungInArbeit?: Set<string>;
}

async function bereicheVon(store: Speicher): Promise<Bereiche> {
  const { speicherBereiche } = await import("../store/eingang.js");
  return speicherBereiche(store);
}

const AUDIT_ACTION = Object.freeze({
  [OUTAGE_VERDICT.FIRST]: "outage_detected",
  [OUTAGE_VERDICT.ALERT]: "outage_alert",
  [OUTAGE_VERDICT.RECOVERED]: "outage_recovered",
});

async function sendeUeberBetterStack({ store, config, code, zeile, nowMs }: {
  store: Speicher;
  config: AlarmConfig;
  code: string;
  zeile: string;
  nowMs: number;
}): Promise<void> {
  const angenommen = await sendeVorfall({
    adresse: config.billing.betterstackAlertUrl,
    anlass: "outage",
    schluessel: code,
    status: "alert",
    meldezeile: zeile,
  });
  const bereiche = await bereicheVon(store);
  await bereiche.ausfall.alarmVersendet({ code, nowMs, channels: angenommen ? ["better-stack"] : [] });
}

function ausfallZeile({ aktion, bucket, zahlen }: { aktion: string; bucket: string; zahlen: AusfallFenster }): string {
  return `${aktion} klasse=${bucket} fehler=${String(zahlen.fehler)} versuche=${String(zahlen.versuche)}`;
}

function meldeImLog({ aktion, zeile, audit }: Pick<Meldung, "aktion" | "zeile" | "audit">): void {
  console.warn(`[outage] ${zeile}`);
  audit(aktion, null, zeile);
}

export async function entwarne({ store, config, audit, bucket, aktion, zeile, nowMs }: Meldung): Promise<void> {
  const bereiche = await bereicheVon(store);
  const marker = await bereiche.ausfall.offenerMarker({ code: bucket });
  if (!marker) return;
  meldeImLog({ aktion, zeile, audit });
  if (marker.lastAttemptAt) {
    const angenommen = await sendeVorfall({
      adresse: config.billing.betterstackAlertUrl,
      anlass: "outage",
      schluessel: bucket,
      status: "resolved",
      meldezeile: zeile,
    });
    if (!angenommen) return;
  }
  await bereiche.ausfall.markerSchliessen({ code: bucket, nowMs });
}

async function schliesseVorfall({ bucket, zahlen, nowMs, store, config, audit }: Kontext): Promise<void> {
  const aktion = AUDIT_ACTION[OUTAGE_VERDICT.RECOVERED];
  await entwarne({ store, config, audit, bucket, aktion, zeile: ausfallZeile({ aktion, bucket, zahlen }), nowMs });
}

async function notiereErstbefund({ bucket, zahlen, nowMs, store, audit }: Kontext): Promise<void> {
  const aktion = AUDIT_ACTION[OUTAGE_VERDICT.FIRST];
  meldeImLog({ aktion, zeile: ausfallZeile({ aktion, bucket, zahlen }), audit });
  const bereiche = await bereicheVon(store);
  await bereiche.ausfall.notizClaimen({ code: bucket, nowMs });
}

export async function meldeBetreiberAlarm({ store, config, audit, bucket, aktion, zeile, nowMs }: Meldung): Promise<void> {
  const bereiche = await bereicheVon(store);
  if (!(await bereiche.ausfall.sendeplatzReserviert({ bucket, nowMs })))
    throw new Error(`meldeBetreiberAlarm: Sendeplatz fuer ${bucket} nicht reserviert`);
  console.warn(`[outage] ${aktion} klasse=${bucket}`);
  audit(aktion, null, zeile);
  await sendeUeberBetterStack({ store, config, code: bucket, zeile, nowMs });
}

export async function meldeBetreiberNotiz({ store, audit, bucket, aktion, zeile, nowMs }: Omit<Meldung, "config">): Promise<void> {
  console.warn(`[outage] ${aktion} klasse=${bucket}`);
  audit(aktion, null, zeile);
  const bereiche = await bereicheVon(store);
  await bereiche.ausfall.notizClaimen({ code: bucket, nowMs });
}

function sendeplatzFrei({ marker, nowMs, config }: {
  marker: Marker | null | undefined;
  nowMs: number;
  config: AlarmConfig;
}): boolean {
  if (!marker) return true;
  const { outageAlertDebounceMs: debounceMs, outageAlertRetryMs: retryMs } = config.billing;
  if (marker.lastAttemptAt && nowMs - Date.parse(marker.lastAttemptAt) < retryMs) return false;
  return meldeErlaubt(marker, nowMs, { debounceMs, retryMs });
}

async function reserviereSendeplatz({ store, config, bucket, nowMs }: {
  store: Speicher;
  config: AlarmConfig;
  bucket: string;
  nowMs: number;
}): Promise<boolean> {
  const bereiche = await bereicheVon(store);
  return bereiche.ausfall.sendeplatzReservieren({
    bucket, nowMs, frei: (marker) => sendeplatzFrei({ marker, nowMs, config }),
  });
}

export async function meldeVollBefund({ store, config, audit, messaging, mailer, bucket, aktion, zeile, nowMs }: Meldung): Promise<void> {
  if (await reserviereSendeplatz({ store, config, bucket, nowMs })) {
    await meldeBetreiberAlarm({ store, config, audit, messaging, mailer, bucket, aktion, zeile, nowMs });
  } else {
    await meldeBetreiberNotiz({ store, audit, bucket, aktion: `${aktion}_entprellt`, zeile, nowMs });
  }
}

function einmaligeMeldungFrei({ marker, nowMs, retryMs }: {
  marker: EinmalMarker | null | undefined;
  nowMs: number;
  retryMs: number;
}): boolean {
  if (!marker) return true;
  return !marker.reportedAt && nowMs - Date.parse(marker.lastAttemptAt) >= retryMs;
}

export async function meldeEinmal({ store, config, audit, messaging, mailer, bucket, aktion, zeile, nowMs }: Meldung): Promise<void> {
  const bereiche = await bereicheVon(store);
  const retryMs = config.billing.outageAlertRetryMs;
  const zuMelden = await bereiche.ausfall.holdEskalationClaimen({
    bucket, nowMs, frei: (marker) => einmaligeMeldungFrei({ marker, nowMs, retryMs }),
  });
  if (!zuMelden) return;
  await meldeBetreiberAlarm({ store, config, audit, messaging, mailer, bucket, aktion, zeile, nowMs });
}

async function sendAlert({ bucket, zahlen, nowMs, store, config, audit, messaging, mailer, schwellen }: Kontext & {
  schwellen: Schwellen;
}): Promise<void> {
  const zeile = alarmZeile({ code: bucket, zahlen, regel: OUTAGE_VERDICT.ALERT, windowMs: schwellen.windowMs });
  await meldeBetreiberAlarm({ store, config, audit, messaging, mailer, bucket, aktion: "outage_alert", zeile, nowMs });
}

interface Kontext {
  urteil: string;
  bucket: string;
  zahlen: AusfallFenster;
  nowMs: number;
  store: Speicher;
  config: AlarmConfig;
  audit: Audit;
  messaging?: unknown;
  mailer?: unknown;
}

const VERDICT_HANDLERS: Readonly<Record<string, Handler | undefined>> = Object.freeze({
  [OUTAGE_VERDICT.FIRST]: notiereErstbefund,
  [OUTAGE_VERDICT.RECOVERED]: schliesseVorfall,
  [OUTAGE_VERDICT.ALERT]: sendAlert,
});

async function applyOutageVerdict(context: Kontext & { schwellen: Schwellen }): Promise<void> {
  const handler = VERDICT_HANDLERS[context.urteil];
  if (handler) await handler(context);
}

async function claimVerdict({ store, bucket, schwellen, zaehlweise, nowMs }: {
  store: Speicher;
  bucket: string;
  schwellen: Schwellen;
  zaehlweise: Zaehlweise;
  nowMs: number;
}): Promise<{ urteil: string; zahlen: AusfallFenster }> {
  const bereiche = await bereicheVon(store);
  const { windowMs } = schwellen;
  return bereiche.ausfall.urteilClaimen({
    bucket,
    nowMs,
    windowMs,
    beurteile: ({ calls, marker }) => {
      const fenster = outageWindow(calls, { nowMs, windowMs, bucket, zaehlweise });
      return beurteileAusfall({ fenster, marker, schwellen, nowMs });
    },
    istAlarm: (ergebnis) => ergebnis.urteil === OUTAGE_VERDICT.ALERT,
  });
}

interface Treffer {
  klasse: Ausfallklasse;
  bucket: string;
}

function outboundTrefferAmAnrufEnde(call: Anruf): Treffer | null {
  if (bridgeStateOf(call) === BRIDGE_STATE.RUECKFALL && istOutboundElProfil(call))
    return { klasse: AUSFALL_KLASSE.OUTBOUND_EL, bucket: OUTBOUND_EL_OUTAGE_CODE };
  const bucket = outageBucket(call.failureReason);
  return bucket !== null && meldetAlsNichtGestartet(call.failureReason)
    ? { klasse: AUSFALL_KLASSE.OUTBOUND, bucket }
    : null;
}

function ausfallTrefferAmAnrufEnde(call: Anruf): Treffer | null {
  if (call.direction === "outbound") return outboundTrefferAmAnrufEnde(call);
  return bridgeStateOf(call) === BRIDGE_STATE.RUECKFALL
    ? { klasse: AUSFALL_KLASSE.INBOUND_EL, bucket: INBOUND_EL_OUTAGE_CODE }
    : null;
}

async function urteilBleibtStumm({ store, call, bucket, schwellen, zaehlweise, nowMs }: {
  store: Speicher;
  call: Anruf;
  bucket: string;
  schwellen: Schwellen;
  zaehlweise: Zaehlweise;
  nowMs: number;
}): Promise<boolean> {
  const { fehler } = outageWindow([call], { nowMs, windowMs: schwellen.windowMs, bucket, zaehlweise });
  if (fehler === 0) return false;
  const bereiche = await bereicheVon(store);
  const marker = await bereiche.ausfall.offenerMarker({ code: bucket });
  return !!marker && !meldeErlaubt(marker, nowMs, schwellen);
}

export async function reportSystematicOutage({ store, config, call, audit, messaging, mailer }: Omit<Sweep, "nowMs"> & {
  call: Anruf;
}): Promise<void> {
  try {
    const treffer = ausfallTrefferAmAnrufEnde(call);
    if (!treffer) return;
    const { klasse, bucket } = treffer;
    const nowMs = Date.parse(call.endedAt) || jetztMs();
    const schwellen = klasse.schwellen(config);
    const { zaehlweise } = klasse;
    if (await urteilBleibtStumm({ store, call, bucket, schwellen, zaehlweise, nowMs })) return;
    const { urteil, zahlen } = await claimVerdict({ store, bucket, schwellen, zaehlweise, nowMs });
    await applyOutageVerdict({ urteil, bucket, zahlen, schwellen, nowMs, store, config, audit, messaging, mailer });
  } catch (err) {
    console.error("[outage] Ausfall-Melder fehlgeschlagen:", err instanceof Error ? err.message : String(err));
  }
}

function offeneAusfaelle(offeneMarker: Marker[], config: AlarmConfig): { marker: Marker; zaehlweise: Zaehlweise; schwellen: Schwellen }[] {
  return offeneMarker.flatMap((marker) => {
    const klasse = ausfallKlasseVonMarker(marker.code);
    return klasse === null ? [] : [{ marker, zaehlweise: klasse.zaehlweise, schwellen: klasse.schwellen(config) }];
  });
}

export async function runOutageRecoverySweep({ store, config, audit, nowMs = jetztMs(), entwarnungInArbeit = new Set<string>() }: Sweep): Promise<void> {
  const bereiche = await bereicheVon(store);
  const ausfaelle = offeneAusfaelle(await bereiche.ausfall.offeneMarkerListe(), config);
  if (ausfaelle.length === 0) return;
  const groesstesFensterMs = Math.max(...ausfaelle.map(({ schwellen }) => schwellen.windowMs));
  const calls = await bereiche.ausfall.anrufeImFenster({ nowMs, windowMs: groesstesFensterMs });
  for (const { marker, zaehlweise, schwellen } of ausfaelle) {
    const fenster = outageWindow(calls, { nowMs, windowMs: schwellen.windowMs, bucket: marker.code, zaehlweise });
    const { urteil } = beurteileAusfall({ fenster, marker, schwellen, nowMs });
    if (urteil !== OUTAGE_VERDICT.RECOVERED || entwarnungInArbeit.has(marker.code)) continue;
    entwarnungInArbeit.add(marker.code);
    try {
      await schliesseVorfall({ urteil, bucket: marker.code, zahlen: fenster, nowMs, store, config, audit });
    } finally {
      entwarnungInArbeit.delete(marker.code);
    }
  }
}

const SELF_TEST_BUCKET = "self-test:alert-channel";

function istFehlergrundEimer(code: string): boolean {
  return code.startsWith(NOT_PLACED) || code.startsWith(AT_CAPACITY);
}

function ausfallKlasseVonMarker(code: string): Ausfallklasse | null {
  if (code === INBOUND_EL_OUTAGE_CODE) return AUSFALL_KLASSE.INBOUND_EL;
  if (code === OUTBOUND_EL_OUTAGE_CODE) return AUSFALL_KLASSE.OUTBOUND_EL;
  return istFehlergrundEimer(code) ? AUSFALL_KLASSE.OUTBOUND : null;
}

function selfTestFaellig(marker: Marker | null | undefined, nowMs: number, intervalMs: number): boolean {
  if (intervalMs <= 0) return false;
  if (!marker?.lastAttemptAt) return true;
  return nowMs - Date.parse(marker.lastAttemptAt) >= intervalMs;
}

export async function runAlertChannelSelfTest({ store, config, audit, nowMs = jetztMs() }: Sweep): Promise<void> {
  try {
    const intervalMs = config.billing.outageAlertSelfTestIntervalMs;
    const bereiche = await bereicheVon(store);
    const faellig = await bereiche.ausfall.selbsttestClaimen({
      bucket: SELF_TEST_BUCKET,
      nowMs,
      faellig: (marker) => selfTestFaellig(marker, nowMs, intervalMs),
    });
    if (!faellig) return;
    const zeile = "Hermes Betriebsmeldung\nAlarmkanal funktioniert (Selbsttest)";
    console.warn("[outage] alert_channel_self_test");
    audit("alert_channel_self_test", null, zeile);
    await sendeUeberBetterStack({ store, config, code: SELF_TEST_BUCKET, zeile, nowMs });
  } catch (err) {
    console.error("[outage] Alarmkanal-Selbsttest fehlgeschlagen:", err instanceof Error ? err.message : String(err));
  }
}

function platformHoldBucket(numberId: string): string {
  return `hold:${NUMBER_HOLD_REASON.PLATFORM_IN_USE}:${numberId}`;
}

function holdEskalationsZahlen(candidates: Nummer[]): { kuendigungen: number; nummern: number } {
  return { kuendigungen: new Set(candidates.map((nummer) => nummer.tenantId)).size, nummern: candidates.length };
}

function holdZeile({ kuendigungen, nummern }: { kuendigungen: number; nummern: number }): string {
  return (
    "Hermes Betriebsmeldung\n" +
    `klasse=${NUMBER_HOLD_REASON.PLATFORM_IN_USE} kuendigungen=${String(kuendigungen)} nummern=${String(nummern)} ` +
    "warten seit ueber der Eskalations-Schwelle auf die Freigabe einer Rufnummer"
  );
}

async function meldeHoldEskalation({ store, config, audit, messaging, mailer, numberId, zahlen, nowMs, holdInZustellung }: Required<Pick<Sweep, "nowMs" | "holdInZustellung">> &
  Omit<Sweep, "nowMs" | "holdInZustellung"> & {
    numberId: string;
    zahlen: { kuendigungen: number; nummern: number };
  }): Promise<void> {
  const bucket = platformHoldBucket(numberId);
  if (holdInZustellung.has(bucket)) return;
  holdInZustellung.add(bucket);
  try {
    await meldeEinmal({
      store, config, audit, messaging, mailer,
      bucket, aktion: "platform_hold_escalation", zeile: holdZeile(zahlen), nowMs,
    });
  } finally {
    holdInZustellung.delete(bucket);
  }
}

export async function runPlatformHoldEscalationSweep({ store, config, audit, messaging, mailer, nowMs = jetztMs(), holdInZustellung }: Sweep): Promise<void> {
  if (!holdInZustellung) throw new Error("runPlatformHoldEscalationSweep braucht holdInZustellung");
  try {
    const maxAgeMs = config.billing.platformHoldEscalationMaxAgeMs;
    if (maxAgeMs <= 0) return;
    const bereiche = await bereicheVon(store);
    const candidates = await bereiche.ausfall.holdKandidaten({ nowMs, maxAgeMs });
    const zahlen = holdEskalationsZahlen(candidates);
    for (const number of candidates)
      await meldeHoldEskalation({ store, config, audit, messaging, mailer, numberId: number.id, zahlen, nowMs, holdInZustellung });
  } catch (err) {
    console.error("[outage] HOLD-Eskalation fehlgeschlagen:", err instanceof Error ? err.message : String(err));
  }
}

export function makeOutageWatch({ store, config, audit, messaging, mailer }: Omit<Sweep, "nowMs" | "holdInZustellung" | "entwarnungInArbeit">): {
  runRecoverySweep: () => Promise<void>;
  runAlertChannelSelfTest: () => Promise<void>;
  runHoldEscalationSweep: () => Promise<void>;
} {
  const holdInZustellung = new Set<string>();
  const entwarnungInArbeit = new Set<string>();
  return {
    runRecoverySweep: () => runOutageRecoverySweep({ store, config, audit, entwarnungInArbeit }),
    runAlertChannelSelfTest: () => runAlertChannelSelfTest({ store, config, audit, messaging, mailer }),
    runHoldEscalationSweep: () => runPlatformHoldEscalationSweep({ store, config, audit, messaging, mailer, holdInZustellung }),
  };
}
