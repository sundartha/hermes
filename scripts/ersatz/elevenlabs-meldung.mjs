import { createHmac } from "node:crypto";

import { hermesAdresse, HTTP_OK, sendeAnHermesMitText, stelleZu } from "./hilfe.mjs";

const MELDUNGEN_PFAD = "/webhooks/elevenlabs/meldungen";
const SIGNATUR_KOPF = "elevenlabs-signature";
const ZUSTELLUNGEN_HOECHSTENS = 30;
const MS_JE_SEKUNDE = 1000;

const jetztSekunden = () => Math.floor(Date.now() / MS_JE_SEKUNDE);

function signiere(geheimnis, roh) {
  const zeit = jetztSekunden();
  return `t=${zeit},v0=${createHmac("sha256", geheimnis).update(`${zeit}.${roh}`).digest("hex")}`;
}

export function erzeugeGespraechsmeldung(umgebung) {
  const hermes = hermesAdresse(umgebung);
  const geheimnis = umgebung.ELEVENLABS_WEBHOOK_SECRET;
  if (!hermes) return () => {};
  if (!geheimnis) {
    console.warn("[ersatz] ohne ELEVENLABS_WEBHOOK_SECRET meldet der Ersatz Hermes keine fertigen Gespraeche");
    return () => {};
  }

  const sende = (roh) =>
    sendeAnHermesMitText(hermes, { pfad: MELDUNGEN_PFAD, kopf: { "content-type": "application/json", [SIGNATUR_KOPF]: signiere(geheimnis, roh) }, roh });

  return (gespraech) => {
    const roh = JSON.stringify({ type: "post_call_transcription", event_timestamp: jetztSekunden(), data: gespraech });
    const nenneFehler = (grund) => console.error(`[ersatz] Hermes nahm das Gespraech ${gespraech.conversation_id} nicht an: ${grund}`);
    stelleZu(() => sende(roh), ZUSTELLUNGEN_HOECHSTENS).then(
      ({ status }) => status === HTTP_OK || nenneFehler(status),
      (fehler) => nenneFehler(fehler.message),
    );
  };
}
