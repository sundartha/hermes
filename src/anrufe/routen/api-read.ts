import { Router } from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ANRUF_AKTIV, KUNDENPORTAL_PFAD, PREISUEBERSICHT_URL } from "../../begriffe/eingang.ts";
import { hatLaufendesAbo, statuszeileAusKopie, tarifFehlt, tenantQuotaView, planUsagePercent } from "../../billing/eingang.ts";
import {
  internalOnly,
  antworteFehler,
  HTTP_NOT_FOUND,
  monthStart,
  pruefeAbfrage,
  jetztDatum,
} from "../../utils/eingang.ts";
import { z } from "zod";
import { nummerStatusText } from "../../i18n/eingang.ts";
import { publicCall, speicherBereiche, upcomingCalendar } from "../../store/eingang.js";
import type { MinutenJeTarif } from "../../config.ts";

type AnrufSicht = Parameters<typeof publicCall>[0];

interface AboLesung {
  abo: {
    subscriptionId?: string | null;
    planSlug?: string | null;
    zustand?: string | null;
    cancelAtPeriodEnd?: boolean | null;
    endetAm?: number | null;
    currentPeriodStart?: number | null;
    currentPeriodEnd?: number | null;
  };
  felder?: { status?: string };
}

interface Speicher {
  aboGelesen: (tenantId: string) => Promise<AboLesung>;
  getCalendar: (tenantId: string) => { end: string }[] | Promise<{ end: string }[]>;
  usageOf: (tenantId: string) => Promise<{ inputTokens: number; outputTokens: number; calls: number }>;
  getCall: (id: string | undefined) => unknown;
  leseCallUngebunden: (id: string) => Promise<AnrufSicht | null | undefined>;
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
  nummern: { nummernsicht: (tenantId: string) => Promise<{ number: string | null; numberStatus: string }> };
  konto: {
    tenantPrivateNumber: (tenantId: string) => Promise<unknown>;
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

const kundenportalUrl = (config: Konfiguration): string =>
  `${(config.server.publicUrl ?? "").replace(/\/+$/, "")}${KUNDENPORTAL_PFAD}`;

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
  const aboLesung = await store.aboGelesen(tenantId);
  const { abo } = aboLesung;
  const quota = await tenantQuotaView(store, tenantId, { abo, minutenJeTarif: config.billing.minutenJeTarif });
  const agentNummer = await bereiche.nummern.nummernsicht(tenantId);
  const { numberStatus } = agentNummer;
  res.json({
    statusLine: statuszeileAusKopie({
      sprache: language,
      aboLesung,
      agent: agentNummer,
      quota,
    }),
    portalUrl: hatLaufendesAbo(abo) ? kundenportalUrl(config) : PREISUEBERSICHT_URL,
    tarifFehlt: tarifFehlt(aboLesung),
    settings: ctx.settings,
    calls: await markiereWartende(store, auszug.calls.map(publicCall)),
    actionItems: auszug.actionItems.slice(0, STATE_ACTION_ITEMS),
    calendar: (await kalenderAb(store, tenantId)).slice(0, STATE_CALENDAR),
    usage: usageView({
      usage: await store.usageOf(tenantId),
      quota,
      callsThisMonth,
    }),
    notifications: auszug.notifications.slice(0, STATE_NOTIFICATIONS),
    agent: {
      number: agentNummer.number,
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
  if (!language || call["status"] === ANRUF_AKTIV || !call["result"]) return null;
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
  const [antwort] = await markiereWartende(store, [publicCall(call)]);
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
  const privateNumber = await bereiche.konto.tenantPrivateNumber(tenantId);
  audit(
    "data_export",
    req,
    `calls=${String(data.calls.length)} actionItems=${String(data.actionItems.length)} notifications=${String(data.notifications.length)}`,
  );
  res.json({ ...data, privateNumber, calls: data.calls.map(publicCall) });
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

  router.get(
    "/api/state",
    internalOnly,
    neuerBegrenzer(),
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
