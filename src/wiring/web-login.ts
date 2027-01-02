import type { Express, Request, RequestHandler, Response } from "express";
import { z } from "zod";
import {
  jetztDatum,
  createGeteilterRateLimiter,
  fehlerText,
  HTTP_SERVER_ERROR,
  imHintergrund,
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  umhuelleAnbieter,
  zeitplanImProzess,
  type Lauf,
  type ZaehleVersuch,
  type Zeitplaner,
} from "../utils/eingang.ts";
import { numberProvisioning } from "../telephony/registry.ts";
import { PROVIDER } from "../begriffe/eingang.ts";
import {
  stripeBilling,
  makeStripeWebhookRoute,
  runContractEndCleanupSweep,
  runKontoLoeschLauf,
  runOffeneKundenLauf,
  runStuendlicherAbgleich,
  verarbeiteKunde,
  mountWiderruf,
  kundenmailEintragen,
  kundenmailLauf,
  makeKundenmailAblage,
  seitenSprache,
  kundenzustandAus,
  nacheinanderJeSchluessel,
  tarifZuPreis,
} from "../billing/eingang.ts";
import { config as globaleConfig, isSelfServiceLive, mailerKonstruierbar } from "../config.ts";
import type { runNummernAbgleich } from "../nummern/eingang.ts";
import type { sendeVorfall as sendeVorfallAnBetreiber } from "../anrufe/eingang.ts";
import { makeSmtpMailer, makeBrevoMailer } from "../betrieb/eingang.ts";
import {
  adminOnly,
  bezahlseitenPfad,
  createPortalRunner as defaultCreatePortalRunner,
  LOGIN_ROUTE,
  makeAccounts,
  makeAdminRoutes,
  makeAuditStore,
  makeEmailBerichtigen,
  makeEmailHatKonto,
  makeFeedbackAnnahme,
  makeKaufKonto,
  makeLoginBremse,
  makeOidc,
  makePortalStore,
  makeSessions,
  makeWebAuthRoutes,
  makeWorkosManagement,
  mountCookieConsentLog,
  mountKundenwunsch,
  mountSelfServiceRoutes,
  nurEingetragene,
  scheduleSessionRetention,
  webAuth,
  webAuthAllowPending,
} from "../kundenkonto/eingang.ts";

type Erstes<F extends (...args: never[]) => unknown> = Parameters<F>[0];
type Konfiguration = typeof globaleConfig;
type Laeufer = Erstes<typeof makeAccounts>;
type Konten = ReturnType<typeof makeAccounts>;
type WillkommenVormerken = NonNullable<NonNullable<Parameters<typeof makeAccounts>[1]>["willkommenVormerken"]>;
type Mailer = ReturnType<typeof makeBrevoMailer> | null;
type StripeDienste = Erstes<typeof makeStripeWebhookRoute> & Erstes<typeof verarbeiteKunde>;
type Kaufteile = Erstes<typeof makeKaufKonto>;
type Vertragsende = Erstes<typeof runContractEndCleanupSweep>;
type Abgleichteile = Erstes<typeof runStuendlicherAbgleich>;
type Kontoloeschung = Erstes<typeof runKontoLoeschLauf>;
type OffeneKunden = Erstes<typeof runOffeneKundenLauf>;
type Selbstbedienung = Erstes<typeof mountSelfServiceRoutes>;
type Nummernabgleich = Erstes<typeof runNummernAbgleich>;

interface Nummern {
  freigabe: NonNullable<Vertragsende["nummernFreigabe"]>;
  abgleich: typeof runNummernAbgleich;
  sipRegistrar?: Vertragsende["sipRegistrar"];
}

type Speicher = Erstes<typeof mountWiderruf>["store"] &
  Erstes<typeof makeAdminRoutes>["store"] &
  Erstes<typeof makeEmailBerichtigen>["store"] &
  Kaufteile["store"] &
  Vertragsende["store"] &
  Abgleichteile["store"] &
  Kontoloeschung["store"] &
  Selbstbedienung["store"] &
  Nummernabgleich["store"] &
  StripeDienste["store"] & {
    stripeAbgleich: OffeneKunden["stripeAbgleich"];
    identitaetSetzenFallsLeer: (...angaben: Parameters<Kaufteile["applyTenantIdentity"]>) => Promise<unknown>;
  };

export interface WebLoginTeile {
  app: Express;
  config: Konfiguration;
  store: Speicher;
  audit: Selbstbedienung["audit"] & StripeDienste["audit"];
  provision: Selbstbedienung["provision"] & Abgleichteile["provision"] & Nummernabgleich["provision"];
  zeitplan?: Zeitplaner | undefined;
  createPortalRunner?: (() => Promise<Laeufer>) | undefined;
  stripeWebhookPath: string;
  appPath: string;
  messaging?: unknown;
  sendeAlarm: StripeDienste["sendeAlarm"];
  sendeVorfall: typeof sendeVorfallAnBetreiber;
  nummern?: Nummern | undefined;
  reiheStripeKundeEin: StripeDienste["reiheStripeKundeEin"] & OffeneKunden["reiheEin"];
}

export interface WebLogin {
  webAuthMw: RequestHandler;
  adminMw: RequestHandler;
  accounts: Konten;
  auditStore: ReturnType<typeof makeAuditStore>;
  zeitplaeneAnmelden: () => Promise<void>;
  verarbeiteStripeKunde: (kunde: string) => Promise<void>;
  feedbackAnnahme: ReturnType<typeof makeFeedbackAnnahme>;
}

function verdrahteWiderruf({ app, runner, store, mailer, webAuthPendingMw, zaehleVersuch }: Omit<Erstes<typeof mountWiderruf>, "abrufeJeMinute">) {
  return mountWiderruf({
    app,
    runner,
    store,
    mailer,
    webAuthPendingMw,
    abrufeJeMinute: globaleConfig.safety.rateLimitPerMin,
    zaehleVersuch,
  });
}

const CONTRACT_END_CLEANUP_INTERVAL_STUNDEN = 6;
const CONTRACT_END_CLEANUP_INTERVAL_MS = CONTRACT_END_CLEANUP_INTERVAL_STUNDEN * MS_PER_HOUR;

const meldeSweepFehler = (logTag: string) => (error: unknown) => {
  console.error(logTag, fehlerText(error));
};

interface Sweep {
  name: string;
  logTag: string;
  intervalMs: number;
}

async function scheduleSweep(zeitplan: Zeitplaner, { name, logTag, intervalMs }: Sweep, sweep: Lauf): Promise<void> {
  await zeitplan.plane(name, intervalMs, { lauf: sweep, beiFehler: meldeSweepFehler(logTag) });
}

function scheduleContractEndCleanup(zeitplan: Zeitplaner, deps: Vertragsende): Promise<void> {
  return scheduleSweep(zeitplan, { name: "contract-end", logTag: "[contract-end]", intervalMs: CONTRACT_END_CLEANUP_INTERVAL_MS }, () => runContractEndCleanupSweep(deps));
}

const ABGLEICH_INTERVAL_MS = MS_PER_HOUR;

function scheduleAbgleich(zeitplan: Zeitplaner, deps: Abgleichteile): Promise<void> {
  return scheduleSweep(zeitplan, { name: "abgleich", logTag: "[abgleich]", intervalMs: ABGLEICH_INTERVAL_MS }, () =>
    runStuendlicherAbgleich(deps),
  );
}

const WIDERRUF_INTERVAL_MINUTEN = 15;
const WIDERRUF_INTERVAL_MS = WIDERRUF_INTERVAL_MINUTEN * MS_PER_MINUTE;

function scheduleWiderruf(zeitplan: Zeitplaner, nachlauf: Lauf): Promise<void> {
  return scheduleSweep(zeitplan, { name: "widerruf", logTag: "[widerruf]", intervalMs: WIDERRUF_INTERVAL_MS }, nachlauf);
}

const KUNDENMAIL_INTERVAL_MS = MS_PER_MINUTE;

function scheduleKundenmail(zeitplan: Zeitplaner, dienste: Erstes<typeof kundenmailLauf>): Promise<void> {
  return scheduleSweep(zeitplan, { name: "kundenmail", logTag: "[kundenmail]", intervalMs: KUNDENMAIL_INTERVAL_MS }, () => kundenmailLauf(dienste));
}

const STRIPE_OFFEN_INTERVAL_MS = MS_PER_MINUTE;
const STRIPE_OFFEN_LOG = "[stripe-offen]";

function scheduleStripeOffen(zeitplan: Zeitplaner, dienste: OffeneKunden): Promise<void> {
  const lauf = () => runOffeneKundenLauf(dienste);
  imHintergrund(lauf, meldeSweepFehler(STRIPE_OFFEN_LOG));
  return scheduleSweep(zeitplan, { name: "stripe-offen", logTag: STRIPE_OFFEN_LOG, intervalMs: STRIPE_OFFEN_INTERVAL_MS }, lauf);
}

const KUNDENWUNSCH_INTERVAL_MS = MS_PER_DAY;

function scheduleKundenwunsch(zeitplan: Zeitplaner, loescheAbgelaufene: Lauf): Promise<void> {
  return scheduleSweep(zeitplan, { name: "kundenwunsch", logTag: "[kundenwunsch]", intervalMs: KUNDENWUNSCH_INTERVAL_MS }, loescheAbgelaufene);
}

const COOKIE_PROTOKOLL_INTERVAL_MS = MS_PER_DAY;

function scheduleCookieProtokoll(zeitplan: Zeitplaner, loescheAbgelaufene: Lauf): Promise<void> {
  return scheduleSweep(zeitplan, { name: "cookie-protokoll", logTag: "[cookie-consent]", intervalMs: COOKIE_PROTOKOLL_INTERVAL_MS }, loescheAbgelaufene);
}

const KONTO_LOESCHEN_INTERVAL_MS = MS_PER_DAY;

function scheduleKontoLoeschen(zeitplan: Zeitplaner, deps: Kontoloeschung): Promise<void> {
  return scheduleSweep(zeitplan, { name: "konto-loeschen", logTag: "[konto-loeschen]", intervalMs: KONTO_LOESCHEN_INTERVAL_MS }, () => runKontoLoeschLauf(deps));
}

const NUMMERN_ABGLEICH_INTERVAL_MS = MS_PER_DAY;

function scheduleNummernAbgleich(zeitplan: Zeitplaner, deps: Nummernabgleich, nummern: Nummern | undefined): Promise<void> {
  return scheduleSweep(
    zeitplan,
    { name: "abgleich-nummern", logTag: "[abgleich-nummern]", intervalMs: NUMMERN_ABGLEICH_INTERVAL_MS },
    async () => {
      if (!nummern?.abgleich) {
        console.warn("[abgleich-nummern] kein Abgleich injiziert - Lauf uebersprungen");
        return;
      }
      return nummern.abgleich(deps);
    },
  );
}

export function selectMailer(
  config: Konfiguration,
  { _makeBrevoMailer = makeBrevoMailer, _makeSmtpMailer = makeSmtpMailer } = {},
): Mailer {
  if (!mailerKonstruierbar(config.mail)) return null;
  if (config.mail.brevoApiKey) return umhuelleAnbieter("brevo", _makeBrevoMailer(config));
  return _makeSmtpMailer(config);
}

function willkommenVormerken(client: Erstes<WillkommenVormerken>, { tenantId, sprache }: Parameters<WillkommenVormerken>[1]): Promise<void> {
  const jetzt = jetztDatum();
  return kundenmailEintragen(client, {
    anlass: "willkommen",
    tenantId,
    aboKennung: tenantId,
    sprache: seitenSprache(sprache),
    planSlug: null,
    vertragsschlussAt: jetzt,
    daten: {},
    freigeben: true,
    jetzt,
  });
}

function makeApplyTenantIdentity(store: Pick<Speicher, "identitaetSetzenFallsLeer">): Kaufteile["applyTenantIdentity"] {
  return async (tenantId, identity) => {
    try {
      await store.identitaetSetzenFallsLeer(tenantId, identity);
    } catch (error) {
      console.error("[web-auth] applyTenantIdentity fehlgeschlagen:", fehlerText(error));
    }
  };
}

function verdrahteKauf({ store, accounts, config, sendeVorfall }: Pick<WebLoginTeile, "store" | "config" | "sendeVorfall"> & { accounts: Konten }) {
  const workos = umhuelleAnbieter("workos", makeWorkosManagement(config));
  const applyTenantIdentity = makeApplyTenantIdentity(store);
  const abrechnung = { kundenzustandAus, nacheinanderJeSchluessel, tarifZuPreis };
  const alarm = ({ schluessel, meldezeile, anlass = "kauf-konto" }: Erstes<Kaufteile["alarm"]> & { anlass?: string }) =>
    sendeVorfall({ adresse: config.billing.betterstackAlertUrl, anlass, schluessel, status: "alert", meldezeile });
  const mandantFuerStripeKunde = makeKaufKonto({ store, billing: stripeBilling, abrechnung, accounts, workos, config, applyTenantIdentity, alarm });
  const emailDienste = {
    emailHatKonto: makeEmailHatKonto({ accounts, workos }),
    emailBerichtigen: makeEmailBerichtigen({ accounts, workos, billing: stripeBilling, store, abrechnung }),
  };
  return { workos, applyTenantIdentity, mandantFuerStripeKunde, emailDienste, alarm };
}

function mountLoginBremse({ app, runner, config }: Pick<WebLoginTeile, "app" | "config"> & { runner: Laeufer }): ZaehleVersuch {
  const { zaehlen } = makeLoginBremse(runner, config.auth.sessionSecret);
  app.use("/auth", createGeteilterRateLimiter({ zaehlen, zweck: "login", limit: config.auth.loginRateLimitPerMin }));
  return zaehlen;
}

interface Zeitplandienste extends Pick<WebLoginTeile, "store" | "config" | "nummern"> {
  alarmieren: Erstes<typeof kundenmailLauf>["alarmieren"];
  zeitplan: Zeitplaner;
  portalRunner: Laeufer;
  telnyxProvisioner: ReturnType<typeof numberProvisioning>;
  auditStore: ReturnType<typeof makeAuditStore>;
  mailer: Mailer;
  accounts: Konten;
  stripeWebhookDeps: Omit<Abgleichteile["abgleichDeps"], "config" | "req">;
  abgleich: Pick<Abgleichteile, "mandantFuerStripeKunde"> & Pick<WebLoginTeile, "provision">;
  widerrufNachlauf: Lauf;
  wuenscheAufraeumen: Lauf;
  cookieProtokollAufraeumen: Lauf;
  workos: Kontoloeschung["workos"];
  offeneKunden: OffeneKunden;
}

async function anmeldenZeitplaene({ alarmieren, zeitplan, portalRunner, store, config, telnyxProvisioner, auditStore, mailer, accounts, stripeWebhookDeps, abgleich, nummern, widerrufNachlauf, wuenscheAufraeumen, cookieProtokollAufraeumen, workos, offeneKunden }: Zeitplandienste): Promise<void> {
  await scheduleSessionRetention(portalRunner, zeitplan);
  await scheduleWiderruf(zeitplan, widerrufNachlauf);
  await scheduleKundenwunsch(zeitplan, wuenscheAufraeumen);
  await scheduleCookieProtokoll(zeitplan, cookieProtokollAufraeumen);
  await scheduleKundenmail(zeitplan, { ablage: makeKundenmailAblage(portalRunner), mailer, accounts, alarmieren });
  await scheduleContractEndCleanup(zeitplan, {
    store,
    numberProvisioner: telnyxProvisioner,
    nummernFreigabe: nummern?.freigabe,
    auditStore, sipRegistrar: nummern?.sipRegistrar,
  });
  await scheduleAbgleich(zeitplan, { store, billing: stripeBilling, abgleichDeps: { ...stripeWebhookDeps, config, req: null }, ...abgleich });
  await scheduleStripeOffen(zeitplan, offeneKunden);
  await scheduleKontoLoeschen(zeitplan, { store, billing: stripeBilling, config, workos, auditStore });
  await scheduleNummernAbgleich(zeitplan, {
    store,
    provision: abgleich.provision,
    numberProvisioner: telnyxProvisioner,
    auditStore,
    eigeneVerbindung: () => globaleConfig.telephony.telnyxConnectionId,
    loeschenFreigegeben: () => globaleConfig.provisioning.nummernOhneKontoLoeschen,
  }, nummern);
}

const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string() }) });

async function zeigePortalstand(portalStore: ReturnType<typeof makePortalStore>, req: Request, res: Response): Promise<void> {
  try {
    const { tenantId } = ANGEMELDET.parse(req).tenant;
    const calls = await portalStore.listCalls(tenantId);
    res.json({ tenantId, calls });
  } catch (fehler) {
    console.error("[portal] state", fehlerText(fehler));
    res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
  }
}

function mountPortalState({ app, webAuthMw, portalStore }: { app: Express; webAuthMw: RequestHandler; portalStore: ReturnType<typeof makePortalStore> }): void {
  app.get("/api/portal/state", webAuthMw, (req, res, next) => {
    zeigePortalstand(portalStore, req, res).catch(next);
  });
}

function mountStripeKunden(app: Express, pfad: string, dienste: StripeDienste): (kunde: string) => Promise<void> {
  const nimmMeldungAn = makeStripeWebhookRoute(dienste);
  app.post(pfad, (req, res, next) => {
    nimmMeldungAn(req, res).catch(next);
  });
  return (kunde) => verarbeiteKunde(dienste, kunde);
}

function anmeldeSperren({ config, sessions, accounts }: { config: Konfiguration; sessions: ReturnType<typeof makeSessions>; accounts: Konten }) {
  const { sessionSecret: secret, adminEmails } = config.auth;
  return {
    webAuthMw: webAuth({ secret, sessions, accounts }),
    webAuthPendingMw: webAuthAllowPending({ secret, sessions, accounts }),
    adminMw: adminOnly({ adminEmails }),
    eingetragenMw: nurEingetragene({ adminEmails }),
  };
}

export async function wireWebLogin({
  app,
  config,
  store,
  audit,
  provision,
  zeitplan = zeitplanImProzess,
  createPortalRunner = defaultCreatePortalRunner,
  stripeWebhookPath,
  appPath,
  messaging,
  sendeAlarm,
  sendeVorfall,
  nummern,
  reiheStripeKundeEin,
}: WebLoginTeile): Promise<WebLogin> {
  const portalRunner = await createPortalRunner();
  const oidc = umhuelleAnbieter("workos", makeOidc(config));
  const accounts = makeAccounts(portalRunner, { defaultCountry: config.provisioning.provisioningCountry, willkommenVormerken });
  const sessions = makeSessions(portalRunner);
  const auditStore = makeAuditStore(portalRunner);
  const telnyxProvisioner = numberProvisioning(PROVIDER.TELNYX);
  const mailer = selectMailer(config);
  const { workos, applyTenantIdentity, mandantFuerStripeKunde, emailDienste, alarm } = verdrahteKauf({ store, accounts, config, sendeVorfall });
  const { webAuthMw, webAuthPendingMw, adminMw, eingetragenMw } = anmeldeSperren({ config, sessions, accounts });

  const zaehleVersuch = mountLoginBremse({ app, runner: portalRunner, config });
  app.use(
    makeWebAuthRoutes({
      secret: config.auth.sessionSecret,
      redirectUri: config.server.publicUrl + "/auth/callback",
      ttlSeconds: config.auth.sessionTtlSeconds,
      loginCookieTtlSeconds: config.auth.loginCookieTtlSeconds,
      oidc,
      accounts,
      sessions,
      audit: auditStore,
      postLoginPath: config.server.webDistDir ? appPath : undefined,
      bezahlPfad: config.server.webDistDir ? bezahlseitenPfad : undefined,
      postLogoutUrl: config.server.publicUrl + LOGIN_ROUTE,
      devLoginEnabled: config.auth.devLoginEnabled,
      applyTenantIdentity,
    }),
  );

  mountPortalState({ app, webAuthMw, portalStore: makePortalStore(portalRunner) });

  app.use(makeAdminRoutes({ accounts, sessions, audit: auditStore, webAuthMw, adminMw, store }));

  const cookieProtokollAufraeumen = mountCookieConsentLog({ app, runner: portalRunner });
  const widerrufNachlauf = verdrahteWiderruf({ app, runner: portalRunner, store, mailer, webAuthPendingMw, zaehleVersuch });
  const wuenscheAufraeumen = mountKundenwunsch({
    app,
    runner: portalRunner,
    mailer,
    publicUrl: config.server.publicUrl,
    zaehleVersuch,
    operatorAuth: { webAuthMw: webAuthPendingMw, adminMw: eingetragenMw },
  });
  const feedbackAnnahme = makeFeedbackAnnahme({ runner: portalRunner, accounts, mailer, publicUrl: config.server.publicUrl, zaehleVersuch });

  if (isSelfServiceLive(config)) {
    app.use(
      mountSelfServiceRoutes({
        store,
        webAuthMw,
        webAuthPendingMw,
        audit,
        config,
        billing: stripeBilling,
        accounts,
        provision,
        auditStore,
        sessions,
        zaehleVersuch,
        numberProvisioner: telnyxProvisioner,
        nummernFreigabe: nummern?.freigabe,
        sipRegistrar: nummern?.sipRegistrar,
        mandantFuerStripeKunde,
        adminEmails: config.auth.adminEmails,
        ...emailDienste,
      }),
    );
  }

  const stripeWebhookDeps = {
    store, accounts, sessions, audit, provision, billing: stripeBilling, mailer,
    numberProvisioner: telnyxProvisioner,
    nummernFreigabe: nummern?.freigabe,
    auditStore, sipRegistrar: nummern?.sipRegistrar,
    mandantFuerStripeKunde,
  };
  const verarbeiteStripeKunde = mountStripeKunden(app, stripeWebhookPath, { config, messaging, sendeAlarm, reiheStripeKundeEin, ...stripeWebhookDeps });

  console.log("[boot] Web-Login aktiv");

  const abgleich = {
    mandantFuerStripeKunde,
    provision,
  };
  const zeitplaeneAnmelden = () =>
    anmeldenZeitplaene({
      alarmieren: (meldung) => {
        sendeAlarm({ messaging, config, store, ...meldung, logTag: "kundenmail", jetzt: () => jetztDatum() });
      },
      zeitplan, portalRunner, store, config, telnyxProvisioner, auditStore, mailer, accounts, stripeWebhookDeps, abgleich, nummern, widerrufNachlauf, wuenscheAufraeumen, cookieProtokollAufraeumen, workos, offeneKunden: { stripeAbgleich: store.stripeAbgleich, reiheEin: reiheStripeKundeEin, alarm } });

  return { webAuthMw, adminMw, accounts, auditStore, zeitplaeneAnmelden, verarbeiteStripeKunde, feedbackAnnahme };
}
