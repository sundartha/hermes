import { aufLoopback } from "./hermes-fuer-auth-probe.js";

function leseText(typ, roh) {
  return typ?.startsWith("application/json") ? JSON.parse(roh).text : undefined;
}

export async function slackKanal(t, antwortet = 200) {
  const nachrichten = [];
  const adresse = await aufLoopback(t, async (anfrage, antwort) => {
    const stuecke = [];
    for await (const stueck of anfrage) stuecke.push(stueck);
    const text = leseText(anfrage.headers["content-type"], Buffer.concat(stuecke).toString());
    nachrichten.push(text ?? "von Slack abgelehnt: kein JSON mit text");
    if (antwortet === "gar nicht") return antwort.destroy();
    return antwort.writeHead(antwortet).end();
  });
  return { adresse, nachrichten };
}
