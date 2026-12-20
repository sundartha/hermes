import http from "node:http";
import { env } from "node:process";

import { erzeugeAnthropic } from "./anthropic.mjs";
import { erzeugeElevenlabs } from "./elevenlabs.mjs";
import { antworteJson, HTTP_FEHLER, HTTP_NICHT_UMGESETZT, HTTP_OK } from "./hilfe.mjs";
import { erzeugeTelnyx } from "./telnyx.mjs";

const STATUS_PFAD = "/status";

export function erzeugeServer(umgebung) {
  const elevenlabs = erzeugeElevenlabs(umgebung);
  const DIENSTE = [erzeugeTelnyx(umgebung, elevenlabs), elevenlabs, erzeugeAnthropic(umgebung)];
  const unbekannt = new Map();

  const zaehleUnbekannt = (methode, pfad) => {
    const schluessel = `${methode} ${pfad}`;
    const eintrag = unbekannt.get(schluessel) ?? { methode, pfad, anzahl: 0 };
    eintrag.anzahl += 1;
    unbekannt.set(schluessel, eintrag);
  };

  const verarbeite = (anfrage, antwort, roh) => {
    const pfad = new URL(anfrage.url, "http://ersatz").pathname;
    if (pfad === STATUS_PFAD) return antworteJson(antwort, HTTP_OK, { unbekanntePfade: [...unbekannt.values()] });
    const dienst = DIENSTE.find((kandidat) => kandidat.passt(anfrage.method, pfad));
    if (dienst) return dienst.behandle({ anfrage, antwort, pfad, roh });
    zaehleUnbekannt(anfrage.method, pfad);
    return antworteJson(antwort, HTTP_NICHT_UMGESETZT, { fehler: "vom Ersatz nicht umgesetzt" });
  };

  return http.createServer((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", () => {
      try {
        verarbeite(anfrage, antwort, Buffer.concat(teile).toString());
      } catch (fehler) {
        console.error("[ersatz] Anfrage fehlgeschlagen:", fehler.message);
        if (antwort.headersSent) antwort.end();
        else antworteJson(antwort, HTTP_FEHLER, { fehler: "Ersatz konnte die Anfrage nicht verarbeiten" });
      }
    });
  });
}

const port = Number(env.PORT);
if (Number.isInteger(port)) {
  erzeugeServer(env).listen(port, () => console.log(`[ersatz] lauscht auf ${port}`));
}
