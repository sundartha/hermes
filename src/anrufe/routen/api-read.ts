import { Router } from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ANRUF_AKTIV, type GespeicherterAnruf, type GespeicherterKunde, KUNDENPORTAL_PFAD, PREISUEBERSICHT_URL } from "../../begriffe/eingang.ts";
import { hatLaufendesAbo, statuszeileAusKopie, tarifFehlt, tenantQuotaView, planUsagePercent } from "../../billing/eingang.ts";
import {
  internalOnly,
  antworteFehler,
  HTTP_NOT_FOUND,
  HTTP_SERVICE_UNAVAILABLE,
  istFristfehler,
  monthStart,
  pruefeAbfrage,
  jetztDatum,
} from "../../utils/eingang.ts";
import { z } from "zod";
import { nummerStatusText } from "../../i18n/eingang.ts";
import { publicCall, speicherBereiche, upcomingCalendar } from "../../store/eingang.js";
import type { MinutenJeTarif } from "../../config.ts";
import { type ErgebnisseIn, leseUebersetzungen } from "../ergebnis-uebersetzen.ts";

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
  imArbeitsschritt: <T>(zu: { tenantId: string; callId?: string }, arbeit: () => Promise<T>) => Promise<T>;
  kundeMitAbo: (tenantId: string) => Promise<Pick<GespeicherterKunde, "ownerName"> & { settings: unknown; aboLesung: AboLesung }>;
  getCalendar: (tenantId: string) => { end: string }[] | Promise<{ end: string }[]>;
  usageOf: (tenantId: string) => Promise<{ inputTokens: number; outputTokens: number; calls: number }>;
  getCall: (id: string | undefined) => unknown;
  anrufFuerAnsicht: (callId: string, nurUnter: { mandant: string }) => Promise<GespeicherterAnruf | null>;
  leitungsplaetze?: { belegteAnrufe: (callIds: string[]) => Promise<Set<string>> };
}

interface AnrufAuszug {
  calls: GespeicherterAnruf[];
  actionItems: unknown[];
  notifications: unknown[];
}

interface Bereiche {
  zustandAnrufe: {
    auszugFuerZustand: (tenantId: string, limit: number) => Promise<AnrufAuszug>;
    anzahlSeit: (tenantId: string, seitIso: string) => Promise<number>;
  };
  nummern: { nummernsicht: (tenantId: string) => Promise<{ number: string | null; numberStatus: string }> };
  konto: {
    tenantPrivateNumber: (tenantId: string) => Promise<GespeicherterKunde["privateNumber"]>;
    exportTenantDataGelesen: (tenantId: string) => Promise<AnrufAuszug>;
  };
}

interface Konfiguration {
  billing: { minutenJeTarif: MinutenJeTarif };
  llm: { llmModel: string };
  voice: { voiceEngine: string };
  server: { publicUrl?: string };
}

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

type AnrufAnsicht = Pick<GespeicherterAnruf, "id" | "direction" | "status" | "answeredAt" | "callControlId">;

const anrufKennung = (anruf: AnrufAnsicht): string => anruf.id;

const wartetMoeglich = (anruf: AnrufAnsicht): boolean =>
  anruf.direction === "outbound" && anruf.status === ANRUF_AKTIV && !anruf.answeredAt && !anruf.callControlId;

async function markiereWartende<T extends AnrufAnsicht>(store: Speicher, anrufe: T[]): Promise<T[]> {
  const kandidaten = anrufe.filter(wartetMoeglich).map(anrufKennung);
  if (!store.leitungsplaetze || kandidaten.length === 0) return anrufe;
  const mitPlatz = await store.leitungsplaetze.belegteAnrufe(kandidaten);
  const wartend = new Set(kandidaten.filter((kennung) => !mitPlatz.has(kennung)));
  return anrufe.map((anruf) => (wartend.has(anrufKennung(anruf)) ? { ...anruf, queued: true } : anruf));
}

const kundenportalUrl = (config: Konfiguration): string =>
  `${(config.server.publicUrl ?? "").replace(/\/+$/, "")}${KUNDENPORTAL_PFAD}`;

interface ZustandAnfrage {
  store: Speicher;
  bereiche: Bereiche;
  config: Konfiguration;
  tenantId: string;
  language: string | undefined;
  ergebnisSprache: string | undefined;
}

async function leseZustand({ store, bereiche, config, tenantId, language, ergebnisSprache }: ZustandAnfrage) {
  const { settings, ownerName, aboLesung } = await store.kundeMitAbo(tenantId);
  const { abo } = aboLesung;
  const auszug = await bereiche.zustandAnrufe.auszugFuerZustand(tenantId, STATE_CALLS);
  const anrufe = await markiereWartende(store, auszug.calls);
  const gespeichert = ergebnisSprache ? await leseUebersetzungen({ tenantId, sprache: ergebnisSprache, anrufe }, settings) : null;
  const callsThisMonth = await bereiche.zustandAnrufe.anzahlSeit(tenantId, monthStart(jetztDatum()).toISOString());
  const quota = await tenantQuotaView(store, tenantId, { abo, minutenJeTarif: config.billing.minutenJeTarif });
  const agentNummer = await bereiche.nummern.nummernsicht(tenantId);
  const { numberStatus } = agentNummer;
  const zustand = {
    statusLine: statuszeileAusKopie({
      sprache: language,
      aboLesung,
      agent: agentNummer,
      quota,
    }),
    portalUrl: hatLaufendesAbo(abo) ? kundenportalUrl(config) : PREISUEBERSICHT_URL,
    tarifFehlt: tarifFehlt(aboLesung),
    settings,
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
      owner: ownerName ?? "",
      model: config.llm.llmModel,
      voiceEngine: config.voice.voiceEngine,
    },
  };
  return { zustand, anrufe, gespeichert };
}

async function zeigeZustand(anfrage: ZustandAnfrage, ergebnisseIn: ErgebnisseIn, res: Response): Promise<void> {
  const { store, tenantId, ergebnisSprache: sprache } = anfrage;
  const { zustand, anrufe, gespeichert } = await store.imArbeitsschritt({ tenantId }, () => leseZustand(anfrage));
  const calls = sprache ? await ergebnisseIn({ tenantId, sprache, anrufe, gespeichert }) : anrufe;
  res.json({ ...zustand, calls: calls.map(publicCall) });
}

const SPRACHANGABE_HOECHSTENS = 35;
const SPRACHANGABE = z.string().min(1).max(SPRACHANGABE_HOECHSTENS);
const ANRUF_ABFRAGE = z.object({ language: SPRACHANGABE.optional() });
const ZUSTAND_ABFRAGE = ANRUF_ABFRAGE.extend({ result_language: SPRACHANGABE.optional() });

interface AnrufAnfrage {
  store: Speicher;
  tenant: Mandant;
  callId: string;
  tenantId: string;
  sprache: string | undefined;
}

async function leseAnruf({ store, tenant, callId, tenantId, sprache }: AnrufAnfrage) {
  const anruf = await store.anrufFuerAnsicht(callId, { mandant: tenantId });
  if (!anruf || !tenant.tenantOwnsCall(anruf, tenantId)) return null;
  const anrufe = await markiereWartende(store, [anruf]);
  if (!sprache) return { anrufe, gespeichert: null };
  const { settings } = await store.kundeMitAbo(tenantId);
  return { anrufe, gespeichert: await leseUebersetzungen({ tenantId, sprache, anrufe }, settings) };
}

async function zeigeAnruf(anfrage: AnrufAnfrage, ergebnisseIn: ErgebnisseIn, res: Response): Promise<void> {
  const { store, callId, tenantId, sprache } = anfrage;
  const gelesen = await store.imArbeitsschritt({ tenantId, callId }, () => leseAnruf(anfrage));
  if (!gelesen) {
    antworteFehler(res, HTTP_NOT_FOUND, "not_found");
    return;
  }
  const [anruf] = sprache ? await ergebnisseIn({ tenantId, sprache, ...gelesen }) : gelesen.anrufe;
  res.json(anruf && publicCall(anruf));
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
  ergebnisseIn = ({ anrufe }) => Promise.resolve(anrufe),
}: {
  store: Speicher;
  config: Konfiguration;
  audit: Protokoll;
  tenant: Mandant;
  neuerBegrenzer?: () => RequestHandler;
  ergebnisseIn?: ErgebnisseIn;
}): Router {
  const { requestTenant, requireTenant } = tenant;
  const router = Router();
  const bereiche = speicherBereiche(store);

  router.get(
    "/api/state",
    internalOnly,
    neuerBegrenzer(),
    (req, res, next) => {
      const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
      if (!abfrage) return;
      const { language, result_language: ergebnisSprache } = abfrage;
      zeigeZustand({ store, bereiche, config, tenantId: requestTenant(req), language, ergebnisSprache }, ergebnisseIn, res).catch(next);
    },
  );

  router.get("/api/calls/:id", internalOnly, (req, res, next) => {
    const abfrage = pruefeAbfrage(res, { schema: ANRUF_ABFRAGE }, req.query);
    if (!abfrage) return;
    const tenantId = requestTenant(req);
    zeigeAnruf({ store, tenant, callId: req.params.id, tenantId, sprache: abfrage.language }, ergebnisseIn, res).catch((err: unknown) => {
      if (istFristfehler(err)) antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "read_timeout");
      else next(err);
    });
  });

  router.get("/api/tenant-data/export", internalOnly, neuerBegrenzer(), (req, res, next) => {
    const tenantId = requireTenant(req, res);
    if (!tenantId) return;
    zeigeExport({ bereiche, audit, req, res, tenantId }).catch(next);
  });

  return router;
}
