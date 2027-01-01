import { config } from "../../../config.ts";
import { LOOKUP_MAX_FACTS } from "../lookup-guard.ts";
import { anfrage, fehler, type Ergebnis } from "../../../utils/eingang.ts";

const SEARCH_PATH = "/search";

const SEARCH_TYPE = "auto";
const ABBRUCH_NAMEN: readonly unknown[] = Object.freeze(["AbortError", "TimeoutError"]);

interface ExaTreffer {
  title?: unknown;
  highlights?: unknown[] | null;
}

interface ExaAntwort {
  results?: (ExaTreffer | null)[] | null;
  costDollars?: { total?: unknown } | null;
}

interface ExaRueckmeldung {
  ok: boolean;
  status: number;
  json: () => Promise<ExaAntwort | null>;
}

type Suchergebnis = { ok: true; facts: string[]; kostenUsd: number | null } | Ergebnis<never>;

function factLineOf(result: ExaTreffer | null): string {
  const parts = [result?.title, result?.highlights?.[0]];
  return parts.filter(Boolean).join(": ");
}

function kostenUsdOf(body: ExaAntwort | null): number | null {
  const total = body?.costDollars?.total;
  return typeof total === "number" && Number.isFinite(total) && total >= 0 ? total : null;
}

export const exaSearch = {
  async searchFacts({ query, timeoutMs }: { query: string; timeoutMs: number }): Promise<Suchergebnis> {
    try {
      const res: ExaRueckmeldung = await anfrage(`${config.research.exaApiBase}${SEARCH_PATH}`, {
        method: "POST",
        headers: {
          "x-api-key": config.research.exaApiKey,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          query,
          type: SEARCH_TYPE,
          numResults: LOOKUP_MAX_FACTS,
          contents: { highlights: true },
        }),
        fristMs: timeoutMs,
      });
      if (!res.ok) return fehler(`http_${String(res.status)}`);
      const body = await res.json();
      return { ok: true, facts: (body?.results ?? []).map(factLineOf).filter(Boolean), kostenUsd: kostenUsdOf(body) };
    } catch (err) {
      return fehler(ABBRUCH_NAMEN.includes(Reflect.get(Object(err), "name")) ? "timeout" : "error");
    }
  },
};
