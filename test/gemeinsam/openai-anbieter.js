import { LLM_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";

const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_NICHT_GEFUNDEN = 404;
const CHAT_PFAD = "/v1/chat/completions";
const VERBRAUCH = { prompt_tokens: 1000, completion_tokens: 17, total_tokens: 1017 };

export const OPENAI_KOMPATIBEL = Object.freeze({
  llmProvider: "openai-kompatibel",
  llmBaseUrl: "https://anbieter.test/v1",
  llmApiKey: LLM_SCHLUESSEL_BEISPIEL,
  llmExtraBody: {},
});

export const textAntwort = (content) => ({
  finish_reason: "stop",
  message: { role: "assistant", content },
});

export const werkzeugAntwort = (name, argumente) => ({
  finish_reason: "tool_calls",
  message: {
    role: "assistant",
    content: null,
    tool_calls: [{ id: "call_1", type: "function", function: { name, arguments: JSON.stringify(argumente) } }],
  },
});

export const fehlerAntwort = (message) => ({ error: { message, type: "invalid_request_error", param: null, code: null } });

const erfolg = (anfrage, auswahl, verbrauch) => ({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1798383570,
  model: anfrage.model,
  choices: [{ index: 0, ...auswahl }],
  usage: verbrauch,
});

export async function starteOpenaiAnbieter(antworte, { verbrauch = VERBRAUCH, alsKoerper = JSON.stringify } = {}) {
  const anbieter = await starteAnbieterServer(({ req, body, res, vermerke }) => {
    const sende = (status, antwort) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(antwort);
    };
    const lehneAb = (status, meldung) => sende(status, JSON.stringify(fehlerAntwort(meldung)));
    const { authorization = "" } = req.headers;
    const weg = `${req.method} ${req.url}`;
    if (weg !== `POST ${CHAT_PFAD}`) return lehneAb(HTTP_NICHT_GEFUNDEN, `Unknown request URL: ${weg}`);
    const anfrage = JSON.parse(body);
    vermerke({ weg, authorization, anfrage });
    if (authorization !== `Bearer ${LLM_SCHLUESSEL_BEISPIEL}`) {
      return lehneAb(HTTP_NICHT_ANGEMELDET, `Incorrect API key provided: ${authorization.replace("Bearer ", "")}`);
    }
    return sende(HTTP_OK, alsKoerper(erfolg(anfrage, antworte(anfrage), verbrauch)));
  });
  return {
    ...anbieter,
    env: { LLM_PROVIDER: "openai-kompatibel", LLM_BASE_URL: `${anbieter.url}/v1`, LLM_API_KEY: LLM_SCHLUESSEL_BEISPIEL },
  };
}
