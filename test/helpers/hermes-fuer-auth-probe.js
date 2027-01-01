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

export function hermesAntwortetWieErwartet(t, { commit, abweichend = {}, kopfzeilen = {} }) {
  const antworten = new Map(
    geprobteAdressen().map(({ adresse, erwartet }) => [
      adresse.replace(VARIABLER_TEIL, PLATZHALTER),
      { status: abweichend[adresse] ?? Number(erwartet.split("/")[0]), kopf: kopfzeilen[adresse] ?? {} },
    ]),
  );
  return aufLoopback(t, (anfrage, antwort) => {
    const { status, kopf } = antworten.get(`${anfrage.method} ${anfrage.url}`) ?? { status: 404, kopf: {} };
    antwort.writeHead(status, { "content-type": "application/json", ...kopf });
    antwort.end(anfrage.url === "/healthz" ? JSON.stringify({ ok: true, commit }) : undefined);
  });
}
