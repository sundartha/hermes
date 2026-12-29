import type { Response } from "express";
import { z } from "zod";
import { verifyStripeSignature } from "../billing/webhook.ts";
import { aboAbgleichen, type AbgleichAbhaengigkeiten, type AbgleichErgebnis, type MandantFuerStripeKunde } from "../billing/abo-abgleich.ts";
import { provisionAuditDetail } from "../billing/provision-outcome.ts";
import {
  HTTP_BAD_REQUEST,
  HTTP_SERVICE_UNAVAILABLE,
  antworteFehler,
  MS_PER_SECOND,
  jetztDatum,
  jetztMs,
} from "../utils/eingang.ts";

type AbgleichDeps = AbgleichAbhaengigkeiten["deps"];

interface Konfiguration {
  billing: AbgleichDeps["config"]["billing"] & { stripeWebhookSecret: string | null | undefined };
  server: AbgleichDeps["config"]["server"];
}

type Abhaengigkeiten = Omit<AbgleichDeps, "config" | "req"> & {
  sendeAlarm: Alarm;
  config: Konfiguration;
  messaging: unknown;
  mandantFuerStripeKunde: MandantFuerStripeKunde;
};

interface Anfrage {
  rawBody: Buffer;
  headers: { "stripe-signature"?: string | undefined };
}

export const AKTIVIERUNG_ALARM_PRAEFIX = "[Hermes] Aktivierung wartet auf Provisioning: ";

const TEXT_ODER_LEER = z.string().nullish().catch(null);
const MELDUNGS_OBJEKT = z.object({ object: TEXT_ODER_LEER, id: TEXT_ODER_LEER, customer: TEXT_ODER_LEER }).passthrough();
const MELDUNGS_DATEN = z.object({ object: MELDUNGS_OBJEKT });
const MELDUNG = z.object({ id: TEXT_ODER_LEER, data: MELDUNGS_DATEN.nullish().catch(null) });

type Alarm = (args: {
  messaging: unknown;
  config: unknown;
  store: unknown;
  prefix: string;
  detail: string;
  logTag: string;
  jetzt: () => Date;
}) => void;

export function kundeDesEreignisses(roh: unknown): { kunde: string | null; ereignis: string | undefined } | null {
  const meldung = MELDUNG.safeParse(roh);
  if (!meldung.success) return null;
  const { id, data } = meldung.data;
  const objekt = data?.object;
  const kunde = objekt?.object === "customer" ? objekt.id : objekt?.customer;
  return { kunde: kunde ?? null, ereignis: id ?? undefined };
}

function kundeDerMeldung(text: string): { kunde: string | null; ereignis: string | undefined } | null {
  try {
    return kundeDesEreignisses(JSON.parse(text));
  } catch {
    return null;
  }
}

type Alarmwege = Pick<Abhaengigkeiten, "config" | "store" | "messaging" | "sendeAlarm">;

function aktivierungAlarmieren({ messaging, config, store, sendeAlarm }: Alarmwege, mandant: string, abgleich: AbgleichErgebnis): void {
  if (abgleich.aktivierung?.activated !== false) return;
  sendeAlarm({
    messaging, config, store, prefix: AKTIVIERUNG_ALARM_PRAEFIX,
    detail: `tenant=${mandant} ${provisionAuditDetail(abgleich.aktivierung.provisioned)}`,
    logTag: "stripe-money-event", jetzt: () => jetztDatum(),
  });
}

function signaturGueltig(req: Anfrage, config: Konfiguration): boolean {
  return verifyStripeSignature({
    rawBody: req.rawBody,
    signatureHeader: req.headers["stripe-signature"],
    secret: config.billing.stripeWebhookSecret,
    nowS: Math.floor(jetztMs() / MS_PER_SECOND),
  });
}

type Verlauf = { art: "kein_mandant" } | { art: "fehler" } | { art: "ok"; mandant: string; abgleich: AbgleichErgebnis };

async function abgleichFuer(
  meldung: { kunde: string | null; ereignis: string | undefined },
  { mandantFuerStripeKunde, ...deps }: Omit<Abhaengigkeiten, "messaging" | "sendeAlarm">,
  req: unknown,
): Promise<Verlauf> {
  try {
    const { kunde } = meldung;
    if (!kunde) return { art: "kein_mandant" };
    const { stripeAbgleich } = deps.store;
    const seit = await stripeAbgleich.melde(kunde);
    const nachgesehenAm = await stripeAbgleich.uhr();
    const gefunden = await mandantFuerStripeKunde(kunde);
    const mandant = gefunden?.id;
    if (mandant === undefined) {
      await stripeAbgleich.erledige(kunde, { gelesenAm: nachgesehenAm });
      return { art: "kein_mandant" };
    }
    const abgleich = await aboAbgleichen({ tenant: mandant, seit, gelesen: gefunden?.gelesen, deps: { ...deps, req } });
    return abgleich.stripeFehler ? { art: "fehler" } : { art: "ok", mandant, abgleich };
  } catch (err) {
    console.error(`[stripe-webhook] Ereignis nicht angewendet event=${String(meldung.ereignis)}: ${err instanceof Error ? err.message : String(err)}`);
    return { art: "fehler" };
  }
}

export function makeStripeWebhookRoute(abhaengigkeiten: Abhaengigkeiten): (req: Anfrage, res: Response) => Promise<void> {
  const { messaging, sendeAlarm, ...dienste } = abhaengigkeiten;
  if (typeof sendeAlarm !== "function") throw new Error("makeStripeWebhookRoute: sendeAlarm fehlt");
  const { config, store, audit } = dienste;
  return async (req, res) => {
    if (!signaturGueltig(req, config)) {
      audit?.("stripe_webhook_rejected", req, "signature");
      antworteFehler(res, HTTP_BAD_REQUEST, "invalid_signature");
      return;
    }
    const meldung = kundeDerMeldung(req.rawBody.toString("utf8"));
    if (!meldung) {
      antworteFehler(res, HTTP_BAD_REQUEST, "bad_payload");
      return;
    }
    const verlauf = await abgleichFuer(meldung, dienste, req);
    if (verlauf.art === "fehler") {
      antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "event_not_applied");
      return;
    }
    if (verlauf.art === "kein_mandant") audit?.("stripe_webhook_ignored", req, "no_tenant");
    else aktivierungAlarmieren({ messaging, config, store, sendeAlarm }, verlauf.mandant, verlauf.abgleich);
    res.json({ received: true });
  };
}
