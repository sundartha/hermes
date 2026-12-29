import { z } from "zod";
import { anfrage } from "../../../utils/eingang.ts";
import { assertTelnyxOk } from "./errors.ts";
import { telnyxAuthHeaders, telnyxUrl } from "./http.ts";

const TARIFE_PFAD = "/v2/tariffs";
const LINK_FRIST_MS = 10_000;
const DATEI_FRIST_MS = 120_000;

const TARIFE = z
  .object({ data: z.object({ global_conversational: z.object({ tariff_link: z.string().url() }) }) })
  .transform(({ data }) => data.global_conversational.tariff_link);

async function preislisteLink(): Promise<string> {
  const antwort = await anfrage(telnyxUrl(TARIFE_PFAD), { headers: telnyxAuthHeaders(), fristMs: LINK_FRIST_MS });
  await assertTelnyxOk(antwort, "preislisteLink", { attachStatus: true });
  const link = TARIFE.safeParse(await antwort.json());
  if (!link.success) throw new Error("Telnyx preislisteLink: Antwort ohne Link zur Preisliste");
  return link.data;
}

async function* preislisteDatei(link: string): AsyncGenerator<Uint8Array> {
  const antwort: unknown = await anfrage(link, { fristMs: DATEI_FRIST_MS });
  if (!(antwort instanceof Response)) throw new Error("Telnyx preislisteDatei: keine lesbare Antwort");
  if (!antwort.ok || !antwort.body) throw new Error(`Telnyx preislisteDatei fehlgeschlagen: HTTP ${antwort.status.toString()}`);
  yield* antwort.body;
}

export const telnyxPreisliste = { preislisteLink, preislisteDatei };
