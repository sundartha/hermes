import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";

import * as container from "../../scripts/last/nachbau-container.mjs";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { mitReserviertemPort } from "./reservierter-port.js";

const KENNUNG_BYTES = 6;

export async function nachgestellterServer(t, antworte = ({ antwort }) => antwort.end("ok")) {
  const aufrufe = [];
  const server = createServer((anfrage, antwort) => {
    aufrufe.push({ pfad: anfrage.url, kopf: anfrage.headers });
    antworte({ anfrage, antwort, nummer: aufrufe.length });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address();
  return { port, adresse: `http://127.0.0.1:${port}`, aufrufe };
}

async function nimmtVerbindungenAn(port) {
  const verbindung = connect(port, "127.0.0.1");
  try {
    await once(verbindung, "connect");
    return true;
  } catch {
    return false;
  } finally {
    verbindung.destroy();
  }
}

export async function mitVerteiler(t, server, arbeit) {
  const kennung = randomBytes(KENNUNG_BYTES).toString("hex");
  t.after(() => container.entferneContainer(kennung));
  await mitReserviertemPort(async (port) => {
    await container.starteVerteiler({ kennung, port, serverPorts: server.map((einer) => einer.port), signal: t.signal });
    await warteAuf("der Verteiler nimmt Verbindungen an", async (abbruch) => {
      while (!(await nimmtVerbindungenAn(port))) abbruch.throwIfAborted();
    });
    await arbeit(`http://127.0.0.1:${port}`);
  });
}
