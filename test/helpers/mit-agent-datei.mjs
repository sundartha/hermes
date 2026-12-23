import { readFileSync } from "node:fs";

import { config } from "../../src/config.ts";
import { ZUORDNUNG_PFAD } from "./el-vorlage-variablen.mjs";

export async function mitAgentDatei(datei, lauf) {
  const { agents } = JSON.parse(readFileSync(ZUORDNUNG_PFAD, "utf8"));
  const eintrag = agents.find((agent) => agent.config === `agent_configs/${datei}`);
  if (!eintrag) throw new Error(`agents.json kennt ${datei} nicht`);
  const ausgehend = config.voice.elevenLabsOutbound;
  const vorher = ausgehend.agentId;
  ausgehend.agentId = eintrag.id;
  try {
    return await lauf();
  } finally {
    ausgehend.agentId = vorher;
  }
}
