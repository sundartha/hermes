import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { warteAufErgebnis } from "./instanz-ausgabe.js";

async function endeOhneAntwort(child, art) {
  if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  const ende = child.signalCode ? `Signal ${child.signalCode}` : `code ${child.exitCode}`;
  return new Error(`Kindprozess beendet (${ende}), bevor er den Auftrag „${art}“ beantwortet hat`);
}

function antwortDesKindes(child, auftrag) {
  const id = randomUUID();
  return new Promise((fertig, gescheitert) => {
    const beiAntwort = (antwort) => {
      if (antwort?.id !== id) return;
      aufhoeren();
      if (antwort.fehler) gescheitert(new Error(antwort.fehler));
      else fertig(antwort.ergebnis);
    };
    const beimEnde = () => {
      aufhoeren();
      endeOhneAntwort(child, auftrag.art).then(gescheitert);
    };
    const aufhoeren = () => child.off("message", beiAntwort).off("disconnect", beimEnde);
    child.on("message", beiAntwort).once("disconnect", beimEnde);
    if (child.connected) child.send({ id, ...auftrag }, (fehler) => fehler && beimEnde());
    else beimEnde();
  });
}

export const frageKind = (child, auftrag) =>
  warteAufErgebnis(() => `Antwort des Kindprozesses auf den Auftrag „${auftrag.art}“`, () => antwortDesKindes(child, auftrag));

export const hintergrundDesKindes = (child) =>
  Object.freeze({
    anhalten: () => frageKind(child, { art: "lauftakteAnhalten" }),
    starte: (name) => frageKind(child, { art: "laufStarten", name }),
    abwarten: () => frageKind(child, { art: "offeneArbeitAbwarten" }),
  });

export const speicherSpitzeDesKindes = (child) => frageKind(child, { art: "speicherSpitzeKiB" });

export const uhrDesKindes = (child, { auchMittenImZugriff = false } = {}) =>
  Object.freeze({
    anhalten: () => frageKind(child, { art: "uhrAnhalten" }),
    vorstellen: (ms) => frageKind(child, { art: "uhrVorstellen", ms, auchMittenImZugriff }),
    messuhrAnhalten: () => frageKind(child, { art: "messuhrAnhalten" }),
    messuhrVorstellen: (ms) => frageKind(child, { art: "messuhrVorstellen", ms }),
    stellen: (zeitpunkt) => frageKind(child, { art: "uhrStellen", zeitpunkt, auchMittenImZugriff }),
  });
