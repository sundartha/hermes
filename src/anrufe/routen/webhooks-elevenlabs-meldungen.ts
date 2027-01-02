import { Router } from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { anrufstartFehlerGrund, ELEVENLABS_MELDUNGEN_PATH } from "../../begriffe/eingang.ts";
import {
  antworteFehler,
  fehlerKennung,
  hmacSignaturGueltig,
  HTTP_FORBIDDEN,
  HTTP_SERVICE_UNAVAILABLE,
  imHintergrund,
  jetztMs,
  MS_PER_SECOND,
} from "../../utils/eingang.ts";
import type { GespraechGemeldet } from "../gespraech-gemeldet.ts";
import type { StartGescheitert } from "../start-gescheitert.ts";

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
const KENNUNG = z.string().nullish().catch(undefined);
const TELEFONAT = z.object({ agent_number: KENNUNG, call_id: KENNUNG, phone_number_id: TEXT }).passthrough();
const GESPRAECHSDATEN = z.object({ phone_call: TELEFONAT.nullish().catch(undefined) }).passthrough();
const GESPRAECH_FERTIG = z.object({
  type: z.literal("post_call_transcription"),
  data: z.object({ conversation_id: z.string().min(1), metadata: GESPRAECHSDATEN.nullable().catch(null) }).passthrough(),
});
const MELDUNG = z.discriminatedUnion("type", [START_GESCHEITERT, GESPRAECH_FERTIG]);
type Meldung = z.infer<typeof MELDUNG>;

interface Abhaengigkeiten {
  bodyParser: RequestHandler;
  startGescheitert: StartGescheitert;
  gespraechGemeldet: GespraechGemeldet;
  config: { voice: { elevenLabsWebhookSecret: string } };
}

function signaturGueltig(req: Request, rohtext: Buffer, geheimnis: string): boolean {
  return hmacSignaturGueltig({
    rohtext,
    kopf: req.get(SIGNATUR_KOPF),
    geheimnis,
    schema: "v0",
    toleranzS: SIGNATUR_TOLERANZ_S,
    jetztS: Math.floor(jetztMs() / MS_PER_SECOND),
  });
}

function meldungAus(rohtext: Buffer): Meldung | null {
  try {
    return MELDUNG.safeParse(JSON.parse(rohtext.toString("utf8"))).data ?? null;
  } catch {
    return null;
  }
}

async function meldeStartGescheitert({ data }: z.infer<typeof START_GESCHEITERT>, startGescheitert: StartGescheitert): Promise<void> {
  const { conversation_id: conversationId, failure_reason: failureReason, metadata } = data;
  const grund = anrufstartFehlerGrund({
    failureReason,
    sipStatus: metadata?.body?.sip_status_code,
    fehlertext: metadata?.body?.error_reason,
  });
  await startGescheitert.melde({ conversationId, grund });
}

async function verarbeite(rohtext: Buffer, { startGescheitert, gespraechGemeldet }: Abhaengigkeiten): Promise<{ spaeterNochmal: boolean }> {
  const meldung = meldungAus(rohtext);
  if (meldung?.type === "post_call_transcription") return gespraechGemeldet.melde(meldung.data);
  if (meldung) await meldeStartGescheitert(meldung, startGescheitert);
  else console.log("[el-meldung] uebergangen grund=unbekannte_form");
  return { spaeterNochmal: false };
}

async function handleMeldung(req: Request, res: Response, abhaengigkeiten: Abhaengigkeiten): Promise<void> {
  const rohtext = Buffer.isBuffer(req.body) ? req.body : null;
  if (!rohtext || !signaturGueltig(req, rohtext, abhaengigkeiten.config.voice.elevenLabsWebhookSecret)) {
    console.log("[el-meldung] abgelehnt grund=signatur");
    antworteFehler(res, HTTP_FORBIDDEN, "invalid_signature");
    return;
  }
  try {
    const { spaeterNochmal } = await verarbeite(rohtext, abhaengigkeiten);
    if (spaeterNochmal) antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "event_not_applied");
    else res.json({ received: true });
  } catch (fehler) {
    console.error(`[el-meldung] nicht verarbeitet: ${fehlerKennung(fehler)}`);
    antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "event_not_applied");
  }
}

export function makeElevenLabsMeldungenRoute(abhaengigkeiten: Abhaengigkeiten): Router {
  const router = Router();
  router.post(ELEVENLABS_MELDUNGEN_PATH, abhaengigkeiten.bodyParser, (req: Request, res: Response, next: NextFunction): void => {
    imHintergrund(() => handleMeldung(req, res, abhaengigkeiten), next);
  });
  return router;
}
