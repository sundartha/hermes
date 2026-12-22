import { readFileSync } from "node:fs";
import { after } from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";

const agentDatei = (name) => new URL(`../../elevenlabs/agent_configs/${name}`, import.meta.url);
const AGENTEN_PFAD = "/v1/convai/agents/";
const HTTP_OK = 200;
const HTTP_FEHLT = 404;

export const agentDateiKonfiguration = (name) => JSON.parse(readFileSync(agentDatei(name), "utf8")).conversation_config;

export const vorlagenKonfiguration = () => agentDateiKonfiguration("staging.json");

export const agentAntwort = (konfiguration = vorlagenKonfiguration()) => ({
  status: HTTP_OK,
  koerper: { agent_id: "egal", conversation_config: konfiguration },
});

export async function starteProbeAgent(antworten = () => agentAntwort()) {
  const abrufe = [];
  const attrappe = await starteAttrappe((anfrage, strom) => {
    anfrage.resume();
    if (!anfrage.url.startsWith(AGENTEN_PFAD)) {
      strom.writeHead(HTTP_FEHLT).end();
      return;
    }
    abrufe.push({ methode: anfrage.method, pfad: anfrage.url, schluessel: anfrage.headers["xi-api-key"] });
    const antwort = antworten(abrufe.length);
    if (antwort === null) return;
    const { status, koerper } = antwort;
    strom.writeHead(status, { "content-type": "application/json" });
    strom.end(typeof koerper === "string" ? koerper : JSON.stringify(koerper));
  });
  return { ...attrappe, abrufe };
}

export async function probeAgentFuerDatei() {
  const agent = await starteProbeAgent();
  after(() => agent.close());
  return agent;
}
