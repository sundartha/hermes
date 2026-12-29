import type { Response } from "express";
import { z } from "zod";
import { verifyStripeSignature } from "../billing/webhook.ts";
import { verarbeiteKunde, type OffeneKundenDienste, type Verlauf } from "../billing/offene-kunden-lauf.ts";
import {
  HTTP_BAD_REQUEST,
  HTTP_SERVICE_UNAVAILABLE,
  antworteFehler,
  MS_PER_SECOND,
  jetztMs,
} from "../utils/eingang.ts";

type Abhaengigkeiten = OffeneKundenDienste & {
  config: { billing: { stripeWebhookSecret: string | null | undefined } };
};

interface Anfrage {
  rawBody: Buffer;
  headers: { "stripe-signature"?: string | undefined };
}

const TEXT_ODER_LEER = z.string().nullish().catch(null);
const MELDUNGS_OBJEKT = z.object({ object: TEXT_ODER_LEER, id: TEXT_ODER_LEER, customer: TEXT_ODER_LEER }).passthrough();
const MELDUNGS_DATEN = z.object({ object: MELDUNGS_OBJEKT });
const MELDUNG = z.object({ id: TEXT_ODER_LEER, data: MELDUNGS_DATEN.nullish().catch(null) });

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

function signaturGueltig(req: Anfrage, config: Abhaengigkeiten["config"]): boolean {
  return verifyStripeSignature({
    rawBody: req.rawBody,
    signatureHeader: req.headers["stripe-signature"],
    secret: config.billing.stripeWebhookSecret,
    nowS: Math.floor(jetztMs() / MS_PER_SECOND),
  });
}

async function vermerkenUndVerarbeiten(dienste: Abhaengigkeiten, kunde: string, req: unknown): Promise<Verlauf> {
  let seit: string;
  try {
    seit = await dienste.store.stripeAbgleich.melde(kunde);
  } catch (err) {
    return { art: "fehler", grund: err instanceof Error ? err.message : String(err) };
  }
  return verarbeiteKunde(dienste, kunde, { seit, req });
}

export function makeStripeWebhookRoute(dienste: Abhaengigkeiten): (req: Anfrage, res: Response) => Promise<void> {
  const { config, audit, sendeAlarm } = dienste;
  if (typeof sendeAlarm !== "function") throw new Error("makeStripeWebhookRoute: sendeAlarm fehlt");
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
    const { kunde, ereignis } = meldung;
    const verlauf: Verlauf = kunde ? await vermerkenUndVerarbeiten(dienste, kunde, req) : { art: "kein_mandant" };
    if (verlauf.art === "fehler") {
      console.error(`[stripe-webhook] Ereignis nicht angewendet event=${String(ereignis)}: ${verlauf.grund}`);
      antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "event_not_applied");
      return;
    }
    if (verlauf.art === "offen") console.error(`[stripe-webhook] Kunde bleibt offen, Hermes holt ihn nach kunde=${String(kunde)} event=${String(ereignis)}: ${verlauf.grund}`);
    if (verlauf.art === "kein_mandant") audit?.("stripe_webhook_ignored", req, "no_tenant");
    res.json({ received: true });
  };
}
