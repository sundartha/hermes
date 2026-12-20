import { createHash, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { env, exit } from "node:process";

import { erzeugeAnthropic } from "./anthropic.mjs";
import { erzeugeElevenlabs } from "./elevenlabs.mjs";
import { antworteJson, HTTP_FEHLER, HTTP_NICHT_BERECHTIGT, HTTP_NICHT_UMGESETZT, HTTP_OK, HTTP_ZU_GROSS } from "./hilfe.mjs";
import { erzeugeTelnyx } from "./telnyx.mjs";

const STATUS_PFAD = "/status";
const GESCHUETZTER_VORSATZ = "/v2/";
const BYTES_JE_KIB = 1024;
const KOERPER_HOECHSTENS_BYTES = BYTES_JE_KIB * BYTES_JE_KIB;

const pruefsumme = (wert) => createHash("sha256").update(wert).digest();

const zugangGueltig = (kopf, zugang) => Boolean(zugang) && timingSafeEqual(pruefsumme(kopf ?? ""), pruefsumme(`Bearer ${zugang}`));

function liesKoerper(anfrage, { zuGross, fertig }) {
  if (Number(anfrage.headers["content-length"]) > KOERPER_HOECHSTENS_BYTES) return zuGross();
  let teile = [];
  let laenge = 0;
  anfrage.on("data", (teil) => {
    if (!teile) return;
    laenge += teil.length;
    if (laenge <= KOERPER_HOECHSTENS_BYTES) teile.push(teil);
    else {
      teile = null;
      anfrage.pause();
      zuGross();
    }
  });
  anfrage.on("end", () => {
    if (teile) fertig(Buffer.concat(teile).toString());
  });
}

function sicher(antwort, schritt) {
  try {
    schritt();
  } catch (fehler) {
    console.error("[ersatz] Anfrage fehlgeschlagen:", fehler.message);
    if (antwort.headersSent) antwort.end();
    else antworteJson(antwort, HTTP_FEHLER, { fehler: "Ersatz konnte die Anfrage nicht verarbeiten" });
  }
}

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

  const nichtUmgesetzt = ({ anfrage, antwort, pfad }) => {
    zaehleUnbekannt(anfrage.method, pfad);
    antworteJson(antwort, HTTP_NICHT_UMGESETZT, { fehler: "vom Ersatz nicht umgesetzt" });
  };

  const verarbeite = (anfrage, antwort) => {
    const pfad = new URL(anfrage.url, "http://ersatz").pathname;
    if (pfad === STATUS_PFAD) return antworteJson(antwort, HTTP_OK, { unbekanntePfade: [...unbekannt.values()] });
    const dienst = DIENSTE.find((kandidat) => kandidat.passt(anfrage.method, pfad));
    if (!dienst) return nichtUmgesetzt({ anfrage, antwort, pfad });
    if (pfad.startsWith(GESCHUETZTER_VORSATZ) && !zugangGueltig(anfrage.headers.authorization, umgebung.ERSATZ_ZUGANG))
      return antworteJson(antwort, HTTP_NICHT_BERECHTIGT, { fehler: "Zugang fehlt oder ist falsch" });
    const behandle = (roh) => dienst.behandle({ anfrage, antwort, pfad, roh, nichtUmgesetzt: () => nichtUmgesetzt({ anfrage, antwort, pfad }) });
    return liesKoerper(anfrage, {
      zuGross: () => {
        antwort.once("finish", () => anfrage.destroy());
        antwort.setHeader("connection", "close");
        antworteJson(antwort, HTTP_ZU_GROSS, { fehler: "Koerper zu gross" });
      },
      fertig: (roh) => sicher(antwort, () => behandle(roh)),
    });
  };

  return http.createServer((anfrage, antwort) => sicher(antwort, () => verarbeite(anfrage, antwort)));
}

function liesEinstellungen() {
  return {
    PORT: env.PORT,
    HERMES_ADRESSE: env.HERMES_ADRESSE,
    ERSATZ_ZUGANG: env.ERSATZ_ZUGANG,
    ERSATZ_TELNYX_SCHLUESSEL: env.ERSATZ_TELNYX_SCHLUESSEL,
    ERSATZ_GESPRAECH_MS: env.ERSATZ_GESPRAECH_MS,
    ELEVENLABS_AGENT_ID: env.ELEVENLABS_AGENT_ID,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: env.ELEVENLABS_INIT_WEBHOOK_TOKEN,
  };
}

const einstellungen = liesEinstellungen();
const bricheAb = (name) => {
  console.error(`[ersatz] Einstellung fehlt oder ist ungueltig: ${name}`);
  exit(1);
};
const istPositiveZahl = (wert) => Number.isFinite(wert) && wert > 0;
if (!einstellungen.ERSATZ_ZUGANG) bricheAb("ERSATZ_ZUGANG");
const port = einstellungen.PORT ? Number(einstellungen.PORT) : Number.NaN;
if (!Number.isInteger(port) || port <= 0) bricheAb("PORT");
if (einstellungen.ERSATZ_GESPRAECH_MS === "") einstellungen.ERSATZ_GESPRAECH_MS = undefined;
if (einstellungen.ERSATZ_GESPRAECH_MS !== undefined && !istPositiveZahl(Number(einstellungen.ERSATZ_GESPRAECH_MS))) bricheAb("ERSATZ_GESPRAECH_MS");
erzeugeServer(einstellungen).listen(port, () => console.log(`[ersatz] lauscht auf ${port}`));
