import { z } from "zod";
import { config } from "../../../config.ts";

const WEB_SEARCH_TOOL_TYPE = "web_search_20250305";
const WEB_SEARCH_TOOL_NAME = "web_search";
const RECHERCHE_KONFIG = z.object({ research: z.object({ researchMaxUses: z.number() }) });

interface WebSearchProviderTurn {
  content?: unknown;
  usage?: { server_tool_use?: { web_search_requests?: number } | null };
}

interface WebSearchWerkzeug {
  type: string;
  name: string;
  max_uses: number;
}

export const anthropicWebSearch = {
  researchTools: (): WebSearchWerkzeug[] => [
    {
      type: WEB_SEARCH_TOOL_TYPE,
      name: WEB_SEARCH_TOOL_NAME,
      max_uses: RECHERCHE_KONFIG.parse(config).research.researchMaxUses,
    },
  ],
  searchCount: (providerTurn?: WebSearchProviderTurn | null): number | null => providerTurn?.usage?.server_tool_use?.web_search_requests ?? null,
};
