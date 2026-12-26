import { z } from "zod";
import { beginneMessung, ERGEBNIS } from "../../utils/anbieter-messung.ts";
import { fehler, ok, type Ergebnis } from "../../utils/ergebnis.ts";
import { HTTP_TOO_MANY_REQUESTS } from "../../utils/http.ts";
import { jetztMs, loescheWecker, stelleWecker } from "../../utils/zeitquelle.ts";

const TTS_PATH = "/v1/text-to-speech/";
const TTS_STREAM_SUFFIX = "/stream";
const DEFAULT_CONTENT_TYPE = "audio/mpeg";
const DETAIL_MAX_CHARS = 300;
const FEHLERNAME = z.object({ name: z.string() });
const ABBRUCH_FEHLERNAME = "AbortError";
const FRIST_FEHLERNAMEN: readonly unknown[] = [ABBRUCH_FEHLERNAME, "TimeoutError"];
const DROSSELUNG_GRUND = `http_${String(HTTP_TOO_MANY_REQUESTS)}`;

interface SynthOptionen {
  fetchImpl: (url: string, init: SynthAnfrage) => Promise<SynthAntwort>;
  apiKey: string;
  voiceId: string;
  model: string;
  voiceSettings?: Record<string, number> | undefined;
  apiBase: string;
  outputFormat: string;
  firstChunkTimeoutMs: number;
  totalTimeoutMs: number;
}

interface SynthAnfrage {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
  fristMs: number;
}

interface SynthLeser {
  read: () => Promise<{ done: boolean; value?: Uint8Array }>;
}

interface SynthAntwort {
  ok: boolean;
  status: number;
  text?: () => Promise<string>;
  body?: { getReader?: () => SynthLeser | undefined } | null;
  headers?: { get: (name: string) => string | null | undefined } | undefined;
}

interface Frist {
  arm: (ms: number) => void;
  clear: () => void;
}

interface AudioErgebnis {
  bytes: Buffer;
  totalMs: number;
  complete: boolean;
}

type SynthFehler = string | { reason: string; detail: string };

type StreamGeoeffnet = Ergebnis<{ reader: SynthLeser; contentType: string }, SynthFehler>;

export type SynthErgebnis = Ergebnis<
  { contentType: string; firstChunkMs: number; audio: Promise<AudioErgebnis> },
  SynthFehler
>;

function makeDeadline(controller: AbortController): Frist {
  let timer: NodeJS.Timeout | undefined;
  return {
    arm(ms: number): void {
      loescheWecker(timer);
      timer = stelleWecker(() => {
        controller.abort();
      }, ms);
    },
    clear(): void {
      loescheWecker(timer);
    },
  };
}

function streamUrl({ apiBase, voiceId, outputFormat }: SynthOptionen): string {
  return (
    `${apiBase}${TTS_PATH}${encodeURIComponent(voiceId)}${TTS_STREAM_SUFFIX}` +
    `?output_format=${encodeURIComponent(outputFormat)}`
  );
}

function contentTypeOderVorgabe(wert: unknown): string {
  return typeof wert === "string" && wert !== "" ? wert : DEFAULT_CONTENT_TYPE;
}

async function errorDetail(res: SynthAntwort): Promise<string> {
  if (typeof res.text !== "function") return "";
  const body = await res.text().catch(() => "");
  return body.slice(0, DETAIL_MAX_CHARS);
}

const fehlernameVon = (err: unknown): string | undefined => FEHLERNAME.safeParse(err).data?.name;

const messergebnisBeiAbbruch = (err: unknown): string =>
  FRIST_FEHLERNAMEN.includes(fehlernameVon(err)) ? ERGEBNIS.ZEITUEBERSCHREITUNG : ERGEBNIS.FEHLER;

const messergebnisBeiAblehnung = (grund: SynthFehler): string =>
  typeof grund === "object" && grund.reason === DROSSELUNG_GRUND ? ERGEBNIS.DROSSELUNG : ERGEBNIS.FEHLER;

async function drainRest({
  reader,
  firstChunk,
  startedAt,
  deadline,
  beendeMessung,
}: {
  reader: SynthLeser;
  firstChunk: Uint8Array;
  startedAt: number;
  deadline: Frist;
  beendeMessung: (ergebnis: string) => void;
}): Promise<AudioErgebnis> {
  const chunks = [firstChunk];
  let ergebnis: string = ERGEBNIS.OK;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) chunks.push(value);
    }
  } catch (err) {
    ergebnis = messergebnisBeiAbbruch(err);
  } finally {
    deadline.clear();
  }
  beendeMessung(ergebnis);
  return { bytes: Buffer.concat(chunks), totalMs: jetztMs() - startedAt, complete: ergebnis === ERGEBNIS.OK };
}

async function openAudioStream(text: string, opts: SynthOptionen, signal: AbortSignal): Promise<StreamGeoeffnet> {
  const { fetchImpl, apiKey, model } = opts;
  const res = await fetchImpl(streamUrl(opts), {
    method: "POST",
    headers: { "xi-api-key": apiKey, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: model, ...(opts.voiceSettings ? { voice_settings: opts.voiceSettings } : {}) }),
    signal,
    fristMs: opts.totalTimeoutMs,
  });
  if (!res.ok) return fehler({ reason: `http_${String(res.status)}`, detail: await errorDetail(res) });
  const reader = res.body?.getReader?.();
  if (!reader) return fehler("no_stream");
  return ok({ reader, contentType: contentTypeOderVorgabe(res.headers?.get("content-type")) });
}

export async function synthesizeSpeechStream(text: string, opts: SynthOptionen): Promise<SynthErgebnis> {
  const startedAt = jetztMs();
  const beendeMessung = beginneMessung({ anbieter: "elevenlabs", vorgang: "sprachausgabe" });
  const controller = new AbortController();
  const deadline = makeDeadline(controller);
  deadline.arm(opts.firstChunkTimeoutMs);
  try {
    const stream = await openAudioStream(text, opts, controller.signal);
    if (!stream.ok) {
      deadline.clear();
      beendeMessung(messergebnisBeiAblehnung(stream.fehler));
      return stream;
    }
    const { reader, contentType } = stream.wert;
    const first = await reader.read();
    deadline.clear();
    if (first.done || !first.value?.length) {
      beendeMessung(ERGEBNIS.FEHLER);
      return fehler("empty_stream");
    }
    deadline.arm(Math.max(0, opts.totalTimeoutMs - (jetztMs() - startedAt)));
    return ok({
      contentType,
      firstChunkMs: jetztMs() - startedAt,
      audio: drainRest({ reader, firstChunk: first.value, startedAt, deadline, beendeMessung }),
    });
  } catch (err) {
    deadline.clear();
    beendeMessung(messergebnisBeiAbbruch(err));
    return fehler(fehlernameVon(err) === ABBRUCH_FEHLERNAME ? "timeout" : "error");
  }
}
