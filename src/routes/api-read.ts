import { Router } from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { statuszeileAusKopie } from "../billing/statuszeile.ts";
import { tenantQuotaView, planUsagePercent } from "../billing/meter.js";
import { internalOnly } from "../utils/vertrauter-aufruf.ts";
import { antworteFehler, HTTP_NOT_FOUND } from "../utils/http.ts";
import { monthStart } from "../utils/month.ts";
import { anrufAusgewertet } from "../call-result.ts";
import { pruefeAbfrage } from "../utils/eingabe-pruefen.ts";
import { z } from "zod";
import { nummerStatusText } from "../i18n/nummer-status-text.ts";
import { activeNumberFor, numberStatusFor, publicCall, speicherBereiche, upcomingCalendar } from "../store.js";
import { KUNDENPORTAL_PFAD } from "../begriffe/app-pfad.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import type { MinutenJeTarif } from "../konfiguration/minuten-je-tarif.ts";

type Zustand = Parameters<typeof activeNumberFor>[0];
type AnrufSicht = Parameters<typeof publicCall>[0];

interface Speicher {
  load: () => Zustand;
  getCalendar: (tenantId: string) => { end: string }[] | Promise<{ end: string }[]>;
  usageOf: (tenantId: string) => { inputTokens: number; outputTokens: number; calls: number };
  getCall: (id: string | undefined) => unknown;
  leseCallUngebunden: (id: string) => Promise<AnrufSicht | null | undefined>;
  einstellungenNachladen?: (tenantId: string) => unknown;
  leitungsplaetze?: { belegteAnrufe: (callIds: string[]) => Promise<Set<string>> };
}

type AnrufAnsicht = AnrufSicht;

interface AnrufAuszug {
  calls: AnrufSicht[];
  actionItems: unknown[];
  notifications: unknown[];
}

interface Bereiche {
  mandant: {
    tenantContext: (tenantId: string) => Promise<{ settings: unknown; ownerName: unknown }>;
  };
  zustandAnrufe: {
    auszugFuerZustand: (tenantId: string, limit: number) => Promise<AnrufAuszug>;
    anzahlSeit: (tenantId: string, seitIso: string) => Promise<number>;
  };
  konto: {
    tenantSubscription: (tenantId: string) => Promise<{
      zustand?: string | null;
      cancelAtPeriodEnd?: boolean | null;
      endetAm?: number | null;
      currentPeriodEnd?: number | null;
    }>;
    exportTenantDataGelesen: (tenantId: string) => Promise<AnrufAuszug>;
  };
}

interface Konfiguration {
  billing: { minutenJeTarif: MinutenJeTarif };
  llm: { claudeModel: string };
  voice: { voiceEngine: string };
  server: { publicUrl?: string };
}

export interface ZusammenfassungAnfrage {
  tenantId: string;
  callId: string;
  text: string;
  von: unknown;
  nach: unknown;
}

type ZusammenfassungUebersetzen = (anfrage: ZusammenfassungAnfrage) => Promise<string | null>;

type Protokoll = (aktion: string, req: Request, detail: string) => unknown;

interface Mandant {
  requestTenant: (req: Request) => string;
  requireTenant: (req: Request, res: Response) => string | null | undefined;
  tenantOwnsCall: (call: unknown, tenantId: string) => boolean;
}

const aktiveNummerVon: (state: Zustand, tenantId: string) => string | null = activeNumberFor;
const kalenderAb: (store: Speicher, tenantId: string) => Promise<unknown[]> = upcomingCalendar;

export const STATE_CALLS = 30,
  STATE_ACTION_ITEMS = 50,
  STATE_CALENDAR = 10,
  STATE_NOTIFICATIONS = 10;

function usageView({
  usage,
  quota,
  callsThisMonth,
}: {
  usage: { inputTokens: number; outputTokens: number; calls: number };
  quota: unknown;
  callsThisMonth: number;
}): object {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    calls: usage.calls,
    callsThisMonth,
    planUsagePercent: planUsagePercent(quota),
  };
}

const anrufKennung = (anruf: AnrufAnsicht): string => String(anruf["id"]);

const wartetMoeglich = (anruf: AnrufAnsicht): boolean =>
  anruf["direction"] === "outbound" && anruf["status"] === ANRUF_AKTIV && !anruf["answeredAt"] && !anruf["callControlId"];

async function markiereWartende<T extends AnrufAnsicht>(store: Speicher, anrufe: T[]): Promise<T[]> {
  const kandidaten = anrufe.filter(wartetMoeglich).map(anrufKennung);
  if (!store.leitungsplaetze || kandidaten.length === 0) return anrufe;
  try {
    const mitPlatz = await store.leitungsplaetze.belegteAnrufe(kandidaten);
    const wartend = new Set(kandidaten.filter((kennung) => !mitPlatz.has(kennung)));
    return anrufe.map((anruf) => (wartend.has(anrufKennung(anruf)) ? { ...anruf, queued: true } : anruf));
  } catch (fehler) {
    console.error("[api-read] Leitungsplaetze nicht lesbar, Anrufe ohne queued:", fehler instanceof Error ? fehler.message : fehler);
    return anrufe;
  }
}

async function zeigeZustand({
  store,
  bereiche,
  config,
  tenantId,
  language,
  res,
}: {
  store: Speicher;
  bereiche: Bereiche;
  config: Konfiguration;
  tenantId: string;
  language: string | undefined;
  res: Response;
}): Promise<void> {
  const ctx = await bereiche.mandant.tenantContext(tenantId);
  const auszug = await bereiche.zustandAnrufe.auszugFuerZustand(tenantId, STATE_CALLS);
  const jetzt = jetztDatum();
  const monatsanfang = monthStart(jetzt);
  const callsThisMonth = await bereiche.zustandAnrufe.anzahlSeit(tenantId, monatsanfang.toISOString());
  const s = store.load();
  const quota = tenantQuotaView(store, tenantId, config.billing.minutenJeTarif);
  const numberStatus = numberStatusFor(s, tenantId);
  const agentNummer = { number: aktiveNummerVon(s, tenantId), numberStatus };
  res.json({
    statusLine: statuszeileAusKopie({
      sprache: language,
      abo: await bereiche.konto.tenantSubscription(tenantId),
      agent: agentNummer,
      quota,
    }),
    portalUrl: `${(config.server.publicUrl ?? "").replace(/\/+$/, "")}${KUNDENPORTAL_PFAD}`,
    settings: ctx.settings,
    calls: await markiereWartende(store, auszug.calls.map(publicCall)),
    actionItems: auszug.actionItems.slice(0, STATE_ACTION_ITEMS),
    calendar: (await kalenderAb(store, tenantId)).slice(0, STATE_CALENDAR),
    usage: usageView({
      usage: store.usageOf(tenantId),
      quota,
      callsThisMonth,
    }),
    notifications: auszug.notifications.slice(0, STATE_NOTIFICATIONS),
    agent: {
      number: aktiveNummerVon(s, tenantId),
      numberStatus,
      numberStatusText: nummerStatusText(language, numberStatus),
      owner: ctx.ownerName,
      model: config.llm.claudeModel,
      voiceEngine: config.voice.voiceEngine,
    },
  });
}

const ZUSAMMENFASSUNG_ERLAUBT = z.object({ allowSummaries: z.literal(true) });
const SPRACHANGABE_HOECHSTENS = 35;
const SPRACHANGABE = z.string().min(1).max(SPRACHANGABE_HOECHSTENS);
const ANRUF_ABFRAGE = z.object({ language: SPRACHANGABE.optional() });

async function uebersetzteZusammenfassung({
  bereiche,
  uebersetzen,
  call,
  tenantId,
  language,
}: {
  bereiche: Bereiche;
  uebersetzen: ZusammenfassungUebersetzen;
  call: AnrufAnsicht;
  tenantId: string;
  language: string | undefined;
}): Promise<string | null> {
  const summary = call["summary"];
  if (!language || call["status"] === ANRUF_AKTIV || !anrufAusgewertet({ result: call["result"], objectiveAchieved: call["objectiveAchieved"] })) return null;
  if (typeof summary !== "string" || summary === "") return null;
  const { settings } = await bereiche.mandant.tenantContext(tenantId);
  if (!ZUSAMMENFASSUNG_ERLAUBT.safeParse(settings).success) return null;
  return uebersetzen({ tenantId, callId: String(call["id"]), text: summary, von: call["language"], nach: language });
}

async function zeigeAnruf({
  store,
  bereiche,
  uebersetzen,
  tenant,
  callId,
  tenantId,
  language,
  res,
}: {
  store: Speicher;
  bereiche: Bereiche;
  uebersetzen: ZusammenfassungUebersetzen;
  tenant: Mandant;
  callId: string;
  tenantId: string;
  language: string | undefined;
  res: Response;
}): Promise<void> {
  const call = await store.leseCallUngebunden(callId);
  if (!call || !tenant.tenantOwnsCall(call, tenantId)) {
    antworteFehler(res, HTTP_NOT_FOUND, "not_found");
    return;
  }
  const sichtbar = call["status"] === ANRUF_AKTIV && call["elNachlaufStartedAt"] ? { ...call, status: "completed" } : call;
  const [antwort] = await markiereWartende(store, [publicCall(sichtbar)]);
  const uebersetzt = await uebersetzteZusammenfassung({ bereiche, uebersetzen, call, tenantId, language });
  res.json(uebersetzt === null ? antwort : { ...antwort, summary: uebersetzt });
}

async function zeigeExport({
  bereiche,
  audit,
  req,
  res,
  tenantId,
}: {
  bereiche: Bereiche;
  audit: Protokoll;
  req: Request;
  res: Response;
  tenantId: string;
}): Promise<void> {
  const data = await bereiche.konto.exportTenantDataGelesen(tenantId);
  audit(
    "data_export",
    req,
    `calls=${String(data.calls.length)} actionItems=${String(data.actionItems.length)} notifications=${String(data.notifications.length)}`,
  );
  res.json({ ...data, calls: data.calls.map(publicCall) });
}

export function makeReadRoutes({
  store,
  config,
  audit,
  tenant,
  neuerBegrenzer = (): RequestHandler =>
    (_req: Request, _res: Response, next: NextFunction) => {
      next();
    },
  zusammenfassungUebersetzen = (): Promise<null> => Promise.resolve(null),
}: {
  store: Speicher;
  config: Konfiguration;
  audit: Protokoll;
  tenant: Mandant;
  neuerBegrenzer?: () => RequestHandler;
  zusammenfassungUebersetzen?: ZusammenfassungUebersetzen;
}): Router {
  const { requestTenant, requireTenant } = tenant;
  const router = Router();
  const bereiche = speicherBereiche(store);

  const einstellungenNachladen = (req: Request, _res: Response, next: NextFunction): void => {
    Promise.resolve(store.einstellungenNachladen?.(requestTenant(req))).then(() => {
      next();
    }, next);
  };

  router.get(
    "/api/state",
    internalOnly,
    neuerBegrenzer(),
    einstellungenNachladen,
    (req, res, next) => {
      const abfrage = pruefeAbfrage(res, { schema: ANRUF_ABFRAGE }, req.query);
      if (!abfrage) return;
      zeigeZustand({ store, bereiche, config, tenantId: requestTenant(req), language: abfrage.language, res }).catch(next);
    },
  );

  router.get("/api/calls/:id", internalOnly, (req, res, next) => {
    const abfrage = pruefeAbfrage(res, { schema: ANRUF_ABFRAGE }, req.query);
    if (!abfrage) return;
    const tenantId = requestTenant(req);
    zeigeAnruf({ store, bereiche, uebersetzen: zusammenfassungUebersetzen, tenant, callId: req.params.id, tenantId, language: abfrage.language, res }).catch(next);
  });

  router.get("/api/tenant-data/export", internalOnly, neuerBegrenzer(), (req, res, next) => {
    const tenantId = requireTenant(req, res);
    if (!tenantId) return;
    zeigeExport({ bereiche, audit, req, res, tenantId }).catch(next);
  });

  return router;
}
