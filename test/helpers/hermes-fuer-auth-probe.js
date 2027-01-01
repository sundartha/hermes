import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

export const PROBE_SKRIPT = fileURLToPath(new URL("../../scripts/probe-auth.sh", import.meta.url));
export const OPENAI_ADRESSE = "GET /.well-known/openai-apps-challenge";

const TABELLE = /<<'TABELLE'\n(.*?)\nTABELLE\n/s;
const PLATZHALTER = "probe-nicht-vorhanden-12345";
const VARIABLER_TEIL = /:[A-Za-z]\w*|\*/g;

export function geprobteAdressen() {
  const [, tabelle] = TABELLE.exec(readFileSync(PROBE_SKRIPT, "utf8"));
  return tabelle.split("\n").map((zeile) => {
    const [, methode, pfad, erwartet] = zeile.split("|");
    return { adresse: `${methode} ${pfad}`, erwartet };
  });
}

export async function aufLoopback(t, antworten) {
  const server = createServer(antworten);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function fragtWerkzeugeAb(anfrage) {
  const stuecke = [];
  for await (const stueck of anfrage) stuecke.push(stueck);
  return anfrage.url === "/mcp" && Buffer.concat(stuecke).includes("tools/list");
}

export function hermesAntwortetWieErwartet(t, { commit, healthz, abweichend = {}, kopfzeilen = {}, werkzeugliste = 401 }) {
  const antworten = new Map(
    geprobteAdressen().map(({ adresse, erwartet }) => [
      adresse.replace(VARIABLER_TEIL, PLATZHALTER),
      { status: abweichend[adresse] ?? Number(erwartet.split("/")[0]), kopf: kopfzeilen[adresse] ?? {} },
    ]),
  );
  const gesundheit = healthz ?? (() => [antworten.get("GET /healthz").status, { ok: true, commit }]);
  return aufLoopback(t, async (anfrage, antwort) => {
    const { status, kopf } = antworten.get(`${anfrage.method} ${anfrage.url}`) ?? { status: 404, kopf: {} };
    const senden = (code, koerper) => {
      antwort.writeHead(code, { "content-type": "application/json", ...kopf });
      antwort.end(koerper === undefined ? undefined : JSON.stringify(koerper));
    };
    if (await fragtWerkzeugeAb(anfrage)) return senden(werkzeugliste);
    return anfrage.url === "/healthz" ? senden(...gesundheit(anfrage)) : senden(status);
  });
}
