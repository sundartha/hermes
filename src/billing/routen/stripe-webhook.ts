import type { Response } from "express";
import { z } from "zod";
import { verifyStripeSignature } from "../webhook.ts";
import {
  HTTP_BAD_REQUEST,
  HTTP_SERVICE_UNAVAILABLE,
  antworteFehler,
  MS_PER_SECOND,
  jetztMs,
} from "../../utils/eingang.ts";

interface Abhaengigkeiten {
  config: { billing: { stripeWebhookSecret: string | null | undefined } };
  store: { stripeAbgleich: { melde: (kunde: string) => Promise<unknown> } };
  audit?: ((action: string, req: { ip?: string | undefined }, detail: string) => unknown) | undefined;
  reiheStripeKundeEin: (kunde: string) => unknown;
}

interface Anfrage {
  ip?: string | undefined;
  rawBody?: Buffer | undefined;
  headers: Readonly<Record<string, string | string[] | undefined>>;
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

const fehlertext = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function vermerken({ store }: Abhaengigkeiten, kunde: string, ereignis: string | undefined): Promise<boolean> {
  try {
    await store.stripeAbgleich.melde(kunde);
    return true;
  } catch (err) {
    console.error(`[stripe-webhook] Meldung nicht gespeichert event=${String(ereignis)}: ${fehlertext(err)}`);
    return false;
  }
}

async function abgleichAnstossen({ reiheStripeKundeEin }: Abhaengigkeiten, kunde: string): Promise<void> {
  try {
    await reiheStripeKundeEin(kunde);
  } catch (err) {
    console.error(`[stripe-webhook] Kunde nicht eingereiht, der Minutenlauf holt ihn nach kunde=${kunde}: ${fehlertext(err)}`);
  }
}

export function makeStripeWebhookRoute(dienste: Abhaengigkeiten): (req: Anfrage, res: Response) => Promise<void> {
  const { config, audit } = dienste;
  return async (req, res) => {
    if (!signaturGueltig(req, config)) {
      audit?.("stripe_webhook_rejected", req, "signature");
      antworteFehler(res, HTTP_BAD_REQUEST, "invalid_signature");
      return;
    }
    const meldung = kundeDerMeldung(String(req.rawBody));
    if (!meldung) {
      antworteFehler(res, HTTP_BAD_REQUEST, "bad_payload");
      return;
    }
    const { kunde, ereignis } = meldung;
    if (kunde) {
      if (!(await vermerken(dienste, kunde, ereignis))) {
        antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "event_not_applied");
        return;
      }
      await abgleichAnstossen(dienste, kunde);
    }
    res.json({ received: true });
  };
}
