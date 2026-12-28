import http from "node:http";
import { mitAntwortfrist } from "./antwortfrist.mjs";

const EIGENE_VERBINDUNG = Object.freeze({ agent: false });

export default function anfrageMitFrist(ziel, antwort) {
  if (typeof ziel === "string") return mitAntwortfrist(http.request(ziel, EIGENE_VERBINDUNG, antwort));
  return mitAntwortfrist(http.request({ ...EIGENE_VERBINDUNG, ...ziel }, antwort));
}
