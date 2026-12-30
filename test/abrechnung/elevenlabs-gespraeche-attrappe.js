import { EventEmitter, once } from "node:events";
import http from "node:http";

const GESPRAECH_PFAD = "/v1/convai/conversations/";
const GESPRAECH_61_S = 61;

export const GELOESCHT = Object.freeze({ status: 200, koerper: {} });

export function gespraech(costFiat, dauerSekunden = GESPRAECH_61_S, status = "done") {
  return { status: 200, koerper: { status, metadata: { cost_fiat: costFiat, call_duration_secs: dauerSekunden } } };
}

export async function starteElAttrappe() {
  const antworten = new Map();
  const abrufe = new Map();
  const gehalten = new Map();
  const loeschAntworten = new Map();
  const loeschungen = [];
  const ereignisse = new EventEmitter();
  const beantworteLoeschen = async (id, antwort) => {
    const vorgabe = loeschAntworten.get(id) ?? GELOESCHT;
    loeschungen.push({ id, status: vorgabe.status ?? null });
    if (vorgabe.vorher) await vorgabe.vorher();
    if (vorgabe.abbruch) return antwort.destroy();
    antwort.writeHead(vorgabe.status, { "content-type": "application/json" });
    return antwort.end(JSON.stringify(vorgabe.koerper));
  };
  const beantworte = (id, antwort, methode) => {
    if (id && methode === "DELETE") return beantworteLoeschen(id, antwort);
    const vorgabe = (id && antworten.get(id)) ?? { status: 404, koerper: {} };
    const koerper = id ? { conversation_id: id, ...vorgabe.koerper } : vorgabe.koerper;
    antwort.writeHead(vorgabe.status, { "content-type": "application/json" });
    return antwort.end(JSON.stringify(koerper));
  };
  const server = http.createServer((anfrage, antwort) => {
    const pfad = new URL(anfrage.url, "http://el.test").pathname;
    const id = pfad.startsWith(GESPRAECH_PFAD) ? decodeURIComponent(pfad.slice(GESPRAECH_PFAD.length)) : null;
    if (anfrage.method === "GET" && id) abrufe.set(id, (abrufe.get(id) ?? 0) + 1);
    if (id && gehalten.has(id)) gehalten.get(id).push(() => beantworte(id, antwort, anfrage.method));
    else beantworte(id, antwort, anfrage.method);
    ereignisse.emit("aenderung");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    ereignisse,
    antworte: (gespraechId, vorgabe) => antworten.set(gespraechId, vorgabe),
    abrufe: (gespraechId) => abrufe.get(gespraechId) ?? 0,
    antworteAufLoeschen: (gespraechId, vorgabe) => loeschAntworten.set(gespraechId, vorgabe),
    loeschungen: (gespraechId) => loeschungen.filter(({ id }) => id === gespraechId).map(({ status }) => status),
    wartende: (gespraechId) => gehalten.get(gespraechId)?.length ?? 0,
    halte: (gespraechId) => {
      gehalten.set(gespraechId, []);
      return () => {
        const wartende = gehalten.get(gespraechId) ?? [];
        gehalten.delete(gespraechId);
        for (const antworten of wartende) antworten();
      };
    },
    close: () => {
      for (const id of [...gehalten.keys()]) for (const antworten of gehalten.get(id)) antworten();
      gehalten.clear();
      return new Promise((fertig) => server.close(fertig));
    },
  };
}
