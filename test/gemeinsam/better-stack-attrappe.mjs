import { EventEmitter } from "node:events";
import net from "node:net";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { warteAuf } from "./instanz-ausgabe.js";

const HTTP_OK = 200;

export async function starteBetterStackAttrappe({ antwortStatus = HTTP_OK, halten = false, halteErste = null } = {}) {
  let status = antwortStatus;
  const meldungen = [];
  const wartende = [];
  const schranken = [];
  const gehalten = [];
  const ereignisse = new EventEmitter();
  const istErste = (id) => halteErste !== null && id.startsWith(halteErste) && !meldungen.some((meldung) => meldung.id.startsWith(halteErste));
  const attrappe = await starteAttrappe((anfrage, antwort) => {
    let roh = "";
    anfrage.on("data", (teil) => (roh += teil));
    anfrage.on("end", () => {
      const koerper = JSON.parse(roh);
      const antworten = () => antwort.writeHead(status).end();
      if (!koerper.schranke && (halten || istErste(koerper.incident.id))) gehalten.push(antworten);
      else antworten();
      if (koerper.schranke) return schranken.shift()();
      const { id, status: stand } = koerper.incident;
      meldungen.push({ methode: anfrage.method, contentType: anfrage.headers["content-type"], koerper, id, status: stand, text: koerper.text });
      ereignisse.emit("aenderung");
      for (const wartender of wartende.filter((eintrag) => meldungen.length >= eintrag.anzahl)) wartender.bereit(meldungen);
    });
  });
  const url = `${attrappe.url}/geheimer-eingang-q7x9`;
  const aufMeldungen = (anzahl) =>
    meldungen.length >= anzahl
      ? Promise.resolve(meldungen)
      : warteAuf(
          () => `${anzahl} Meldung(en) erwartet, ${meldungen.length} erhalten`,
          (stelle) =>
            new Promise((bereit, abgelehnt) => {
              wartende.push({ anzahl, bereit });
              stelle.addEventListener("abort", () => abgelehnt(stelle.reason), { once: true });
            }),
        );
  const schranke = () =>
    new Promise((bereit) => {
      schranken.push(bereit);
      abrufMitFrist(url, { method: "POST", body: JSON.stringify({ schranke: true }) });
    });
  const freigeben = () => gehalten.splice(0).forEach((antworten) => antworten());
  const antworteMit = (neu) => {
    status = neu;
  };
  return { url, antworteMit, ereignisse, meldungen, aufMeldungen, schranke, freigeben, close: attrappe.close };
}

export function starteEingangOhneAnnahme() {
  const verbindungen = new Set();
  const server = net.createServer((verbindung) => {
    verbindungen.add(verbindung);
    verbindung.on("close", () => verbindungen.delete(verbindung));
    verbindung.on("error", () => {});
    verbindung.destroy();
  });
  return new Promise((bereit) => {
    server.listen({ port: 0, host: "127.0.0.1" }, () => {
      const { port } = server.address();
      const basis = `http://127.0.0.1:${port}`;
      bereit({
        url: `${basis}/geheimer-eingang-q7x9`,
        host: new URL(basis).host,
        close: () =>
          new Promise((geschlossen) => {
            for (const verbindung of verbindungen) verbindung.destroy();
            server.close(geschlossen);
          }),
      });
    });
  });
}
