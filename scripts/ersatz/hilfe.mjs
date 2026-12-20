export const HTTP_OK = 200;
export const HTTP_NICHT_GEFUNDEN = 404;
export const HTTP_NICHT_UMGESETZT = 501;

export function antworteJson(antwort, status, koerper) {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(koerper));
}

export function jsonVon(roh) {
  try {
    return JSON.parse(roh || "{}");
  } catch {
    return {};
  }
}

export async function sendeAnHermes(hermes, { pfad, kopf = {}, roh }) {
  const antwort = await fetch(`${hermes}${pfad}`, { method: "POST", headers: kopf, body: roh });
  await antwort.arrayBuffer();
  return antwort.status;
}

export function pfadMitAbfrage(adresse) {
  const ziel = new URL(adresse);
  return `${ziel.pathname}${ziel.search}`;
}
