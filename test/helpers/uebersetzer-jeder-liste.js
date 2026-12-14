import http from "node:http";

const HTTP_OK = 200;
const HTTP_ERROR = 500;
const SPRACHCODE = /BCP-47 code "([^"]+)"/;

export const uebersetzung = (sprache, text) => `[${sprache}] ${text}`;

const textDerSystemanweisung = (system) =>
  Array.isArray(system) ? system.map((teil) => String(teil?.text ?? "")).join("\n") : String(system ?? "");

function textDerNachricht(nachricht) {
  const inhalt = nachricht?.content;
  if (typeof inhalt === "string") return inhalt;
  return Array.isArray(inhalt) ? inhalt.map((teil) => String(teil?.text ?? "")).join("") : "";
}

function liste(text) {
  try {
    const wert = JSON.parse(text);
    return Array.isArray(wert) ? wert.filter((eintrag) => typeof eintrag === "string") : [];
  } catch {
    return [];
  }
}

function antwortKoerper(werkzeugName, texte) {
  return JSON.stringify({
    id: "msg_liste",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [{ type: "tool_use", id: "tu_liste", name: werkzeugName, input: { texte } }],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 100 },
  });
}

export async function starteListenUebersetzer() {
  const zustand = { scheitert: false, anfragen: [] };
  const server = http.createServer((anfrage, antwort) => {
    let roh = "";
    anfrage.on("data", (stueck) => (roh += stueck));
    anfrage.on("end", () => {
      const koerper = JSON.parse(roh);
      const sprache = textDerSystemanweisung(koerper.system).match(SPRACHCODE)?.[1] ?? null;
      const schluessel = liste(textDerNachricht(koerper.messages?.[0]));
      zustand.anfragen.push({ sprache, schluessel });
      antwort.writeHead(zustand.scheitert ? HTTP_ERROR : HTTP_OK, { "content-type": "application/json" });
      if (zustand.scheitert) return antwort.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "kaputt" } }));
      const texte = Object.fromEntries(schluessel.map((text) => [text, uebersetzung(sprache, text)]));
      return antwort.end(antwortKoerper(koerper.tool_choice?.name ?? koerper.tools?.[0]?.name, texte));
    });
  });
  await new Promise((bereit) => server.listen(0, "127.0.0.1", bereit));
  return {
    url: `http://127.0.0.1:${String(server.address().port)}`,
    anfragen: () => [...zustand.anfragen],
    scheitern: () => {
      zustand.scheitert = true;
    },
    close: () =>
      new Promise((fertig) => {
        server.closeAllConnections();
        server.close(fertig);
      }),
  };
}
