import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { anrufstartFehlerGrund, ELEVENLABS_MELDUNGEN_PATH } from "../../begriffe/eingang.ts";
import {
  antworteFehler,
  hmacSignaturGueltig,
  HTTP_FORBIDDEN,
  HTTP_SERVICE_UNAVAILABLE,
  imHintergrund,
  jetztMs,
  MS_PER_SECOND,
} from "../../utils/eingang.ts";
import { beendeAnrufZurKonversation } from "../start-gescheitert.ts";
import type { StartGescheitertWege } from "../start-gescheitert.ts";

const SIGNATUR_KOPF = "elevenlabs-signature";
const SIGNATUR_TOLERANZ_S = 1800;

const TEXT = z.string().optional().catch(undefined);
const SIP_ANGABEN = z.object({ sip_status_code: z.number().optional().catch(undefined), error_reason: TEXT });
const METADATEN = z.object({ body: SIP_ANGABEN.optional().catch(undefined) });
const START_GESCHEITERT = z.object({
  type: z.literal("call_initiation_failure"),
  data: z.object({
    conversation_id: z.string().min(1),
    failure_reason: TEXT,
    metadata: METADATEN.optional().catch(undefined),
  }),
});

interface Abhaengigkeiten extends StartGescheitertWege {
  config: { voice: { elevenLabsWebhookSecret: string } };
}

function signaturGueltig(req: Request & { rawBody?: Buffer }, geheimnis: string): boolean {
  return hmacSignaturGueltig({
    rohtext: req.rawBody,
    kopf: req.get(SIGNATUR_KOPF),
    geheimnis,
    schema: "v0",
    toleranzS: SIGNATUR_TOLERANZ_S,
    jetztS: Math.floor(jetztMs() / MS_PER_SECOND),
  });
}

async function verarbeite(koerper: unknown, wege: StartGescheitertWege): Promise<void> {
  const meldung = START_GESCHEITERT.safeParse(koerper);
  if (!meldung.success) return;
  const { conversation_id: conversationId, failure_reason: failureReason, metadata } = meldung.data.data;
  const grund = anrufstartFehlerGrund({
    failureReason,
    sipStatus: metadata?.body?.sip_status_code,
    fehlertext: metadata?.body?.error_reason,
  });
  await beendeAnrufZurKonversation(wege, { conversationId, grund });
}

async function handleMeldung(req: Request, res: Response, { config, ...wege }: Abhaengigkeiten): Promise<void> {
  if (!signaturGueltig(req, config.voice.elevenLabsWebhookSecret)) {
    console.log("[el-meldung] abgelehnt grund=signatur");
    antworteFehler(res, HTTP_FORBIDDEN, "invalid_signature");
    return;
  }
  try {
    await verarbeite(req.body, wege);
  } catch (fehler) {
    console.error("[el-meldung] nicht verarbeitet:", fehler instanceof Error ? fehler.message : String(fehler));
    antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "event_not_applied");
    return;
  }
  res.json({ received: true });
}

export function makeElevenLabsMeldungenRoute(abhaengigkeiten: Abhaengigkeiten): Router {
  const router = Router();
  router.post(ELEVENLABS_MELDUNGEN_PATH, (req: Request, res: Response, next: NextFunction): void => {
    imHintergrund(() => handleMeldung(req, res, abhaengigkeiten), next);
  });
  return router;
}
