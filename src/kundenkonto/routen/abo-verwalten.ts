import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import type { KundenStripe } from "../../begriffe/eingang.ts";
import {
  aboAuftragAusfuehren,
  aboStandFuer,
  einrichtungBeginnen,
  EINRICHTUNG_NICHT_GEFUNDEN,
  wechselvorschauFuer,
  ZAHLUNG_GESCHEITERT,
  type AbgleichAbhaengigkeiten,
  type AboAuftrag,
  type AboSchreiber,
} from "../../billing/eingang.ts";
import {
  ok,
  pruefeAbfrage,
  pruefeKoerper,
  HTTP_CONFLICT,
  HTTP_NOT_FOUND,
  HTTP_PAYMENT_REQUIRED,
  antworteFehler,
} from "../../utils/eingang.ts";
import { betreiberKennzeichen } from "../betreiber.ts";
import { HERABSTUFUNG, HOCHSTUFUNG, HOEHERER_TARIF, ZAHLUNGSMITTEL_AUFTRAG } from "../abo-auftrag-eingaben.ts";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";

export const ABO_STAND_PATH = "/api/self-service/billing/subscription";
const ZAHLUNGSMITTEL_PATH = "/api/self-service/billing/payment-method";

type Vorschaufrage = Parameters<typeof wechselvorschauFuer>[0];

interface Abhaengigkeiten {
  webAuthPendingMw: RequestHandler;
  adminEmails: readonly string[];
  store: Vorschaufrage["store"] & { aboGelesen: (tenant: string) => Promise<{ stripe: Pick<KundenStripe, "customerId"> }> };
  billing: AboSchreiber;
  config: Vorschaufrage["config"] & { billing: { stripePublishableKey: string } };
  abgleichDienste: (req: Request) => AbgleichAbhaengigkeiten["deps"] & Pick<Vorschaufrage, "store" | "config"> & { billing: AboSchreiber };
}

const OHNE_EINGABE = [
  { pfad: "cancel", art: "cancel" },
  { pfad: "resume", art: "resume" },
] as const;
const MIT_TARIF = [
  { pfad: "keep-pro", art: "keep_pro" },
  { pfad: "abort-upgrade", art: "abort_upgrade" },
] as const;
const STATUS_JE_FEHLER: Readonly<Record<string, number>> = {
  [ZAHLUNG_GESCHEITERT]: HTTP_PAYMENT_REQUIRED,
  [EINRICHTUNG_NICHT_GEFUNDEN]: HTTP_NOT_FOUND,
};

const ANGEMELDET = z.object({
  tenant: z.object({
    tenantId: z.string(),
    role: z.string().nullish(),
    email: z.string().nullish(),
    kaufUnbestaetigt: z.boolean().nullish(),
  }),
});

async function stripeKunde({ store }: Abhaengigkeiten, req: Request) {
  const tenant = ANGEMELDET.parse(req).tenant.tenantId;
  const { customerId } = (await store.aboGelesen(tenant)).stripe;
  return { tenant, customerId };
}

type Antwortbar = Awaited<ReturnType<typeof aboStandFuer | typeof wechselvorschauFuer | typeof einrichtungBeginnen | typeof aboAuftragAusfuehren>>;

function antworte(res: Response, ergebnis: Antwortbar): void {
  if (!ergebnis.ok) {
    antworteFehler(res, STATUS_JE_FEHLER[ergebnis.fehler] ?? HTTP_CONFLICT, ergebnis.fehler);
    return;
  }
  res.json(ergebnis.wert);
}

async function zeigeAboStand(abhaengigkeiten: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const { billing, config, adminEmails } = abhaengigkeiten;
  const { customerId } = await stripeKunde(abhaengigkeiten, req);
  const stand = await aboStandFuer({ billing, config, customerId });
  const publishableKey = config.billing.stripePublishableKey || null;
  const { tenant } = ANGEMELDET.parse(req);
  const email = tenant.email ?? null;
  const kennzeichen = betreiberKennzeichen(tenant, adminEmails);
  antworte(res, stand.ok ? ok({ ...stand.wert, publishableKey, email, ...kennzeichen }) : stand);
}

async function zeigeWechselvorschau(abhaengigkeiten: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const abfrage = pruefeAbfrage(res, { schema: HOEHERER_TARIF }, req.query);
  if (!abfrage) return;
  const { store, billing, config } = abhaengigkeiten;
  const kunde = await stripeKunde(abhaengigkeiten, req);
  antworte(res, await wechselvorschauFuer({ store, billing, config, ...kunde, ...abfrage }));
}

async function beginneZahlungsmittel(abhaengigkeiten: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const { billing, config } = abhaengigkeiten;
  const { customerId } = await stripeKunde(abhaengigkeiten, req);
  antworte(res, await einrichtungBeginnen({ billing, config, customerId }));
}

async function beauftrage(abhaengigkeiten: Abhaengigkeiten, auftrag: AboAuftrag, { req, res }: { req: Request; res: Response }) {
  const kunde = await stripeKunde(abhaengigkeiten, req);
  antworte(res, await aboAuftragAusfuehren(auftrag, { ...kunde, dienste: abhaengigkeiten.abgleichDienste(req) }));
}

export function makeAboVerwaltenRoutes(abhaengigkeiten: Abhaengigkeiten): Router {
  const router = Router();

  router.get(
    ABO_STAND_PATH,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling((req, res) => zeigeAboStand(abhaengigkeiten, req, res), billingUnavailable),
  );

  router.get(
    `${ABO_STAND_PATH}/upgrade-preview`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling((req, res) => zeigeWechselvorschau(abhaengigkeiten, req, res), billingUnavailable),
  );

  for (const { pfad, art } of OHNE_EINGABE) {
    router.post(
      `${ABO_STAND_PATH}/${pfad}`,
      abhaengigkeiten.webAuthPendingMw,
      asyncBilling((req, res) => beauftrage(abhaengigkeiten, { art }, { req, res }), billingUnavailable),
    );
  }

  for (const { pfad, art } of MIT_TARIF) {
    router.post(
      `${ABO_STAND_PATH}/${pfad}`,
      abhaengigkeiten.webAuthPendingMw,
      asyncBilling(async (req, res) => {
        const eingabe = pruefeKoerper(res, { schema: HOEHERER_TARIF }, req.body);
        if (eingabe) await beauftrage(abhaengigkeiten, { art, ...eingabe }, { req, res });
      }, billingUnavailable),
    );
  }

  router.post(
    `${ABO_STAND_PATH}/downgrade`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(async (req, res) => {
      const eingabe = pruefeKoerper(res, { schema: HERABSTUFUNG }, req.body);
      if (eingabe) await beauftrage(abhaengigkeiten, { art: "downgrade", ...eingabe }, { req, res });
    }, billingUnavailable),
  );

  router.post(
    `${ABO_STAND_PATH}/upgrade`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(async (req, res) => {
      const eingabe = pruefeKoerper(res, { schema: HOCHSTUFUNG }, req.body);
      if (eingabe) await beauftrage(abhaengigkeiten, { art: "upgrade", ...eingabe }, { req, res });
    }, billingUnavailable),
  );

  router.post(
    ZAHLUNGSMITTEL_PATH,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(
      (req, res) => beginneZahlungsmittel(abhaengigkeiten, req, res),
      billingUnavailable,
    ),
  );

  router.post(
    `${ZAHLUNGSMITTEL_PATH}/confirm`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(async (req, res) => {
      const eingabe = pruefeKoerper(res, { schema: ZAHLUNGSMITTEL_AUFTRAG }, req.body);
      if (eingabe)
        await beauftrage(abhaengigkeiten, { art: "payment_method", ...eingabe }, { req, res });
    }, billingUnavailable),
  );

  return router;
}
