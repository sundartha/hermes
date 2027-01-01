import { aufLoopback } from "./hermes-fuer-auth-probe.js";

function leseText(typ, roh) {
  return typ?.startsWith("application/json") ? JSON.parse(roh).text : undefined;
}

export async function slackKanal(t, antwortet = 200, { jetzt } = { jetzt: () => undefined }) {
  const nachrichten = [];
  const eingangMs = [];
  const adresse = await aufLoopback(t, async (anfrage, antwort) => {
    const stuecke = [];
    for await (const stueck of anfrage) stuecke.push(stueck);
    const text = leseText(anfrage.headers["content-type"], Buffer.concat(stuecke).toString());
    nachrichten.push(text ?? "von Slack abgelehnt: kein JSON mit text");
    eingangMs.push(jetzt());
    const diesmal = Array.isArray(antwortet) ? antwortet[nachrichten.length - 1] : antwortet;
    if (diesmal === "gar nicht") return antwort.destroy();
    return antwort.writeHead(diesmal ?? 200).end();
  });
  return { adresse, nachrichten, eingangMs };
}
