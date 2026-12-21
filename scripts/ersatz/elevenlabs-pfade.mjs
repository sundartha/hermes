import { randomUUID } from "node:crypto";

import { antworteJson, HOECHSTENS_EINTRAEGE, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_ZU_VIELE, jsonVon } from "./hilfe.mjs";

const NUMMERN_MUSTER = /^\/v1\/convai\/phone-numbers$/;
const NUMMER_MUSTER = /^\/v1\/convai\/phone-numbers\/([^/]+)$/;
const EINSTELLUNGEN_MUSTER = /^\/v1\/convai\/settings$/;
const GEHEIMNISSE_MUSTER = /^\/v1\/convai\/secrets$/;
const GEHEIMNIS_MUSTER = /^\/v1\/convai\/secrets\/([^/]+)$/;
const AGENT_MUSTER = /^\/v1\/convai\/agents\/([^/]+)$/;

const unbekannt = (antwort) => antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { detail: "unbekannt" });
const voll = (antwort) => antworteJson(antwort, HTTP_ZU_VIELE, { detail: "Ersatz: Bestand voll" });
const ok = (antwort, koerper) => antworteJson(antwort, HTTP_OK, koerper);

const TRUNK_KONFIG = /^(.+_trunk)_config$/;

function trunkSicht(bisher, konfig) {
  const { credentials, ...rest } = konfig;
  const benutzer = credentials?.username ?? bisher?.username;
  const mitZugang = Boolean(credentials?.password) || bisher?.has_auth_credentials === true;
  return { ...bisher, ...rest, ...(benutzer === undefined ? {} : { username: benutzer }), has_auth_credentials: mitZugang };
}

const GESPERRTE_SCHLUESSEL = new Set(["__proto__", "constructor", "prototype"]);

function uebernehme(eintrag, koerper) {
  for (const [schluessel, wert] of Object.entries(koerper)) {
    if (GESPERRTE_SCHLUESSEL.has(schluessel)) continue;
    const trunk = TRUNK_KONFIG.exec(schluessel);
    if (trunk && wert && typeof wert === "object") Object.assign(eintrag, { [trunk[1]]: trunkSicht(eintrag[trunk[1]], wert) });
    else if (schluessel === "agent_id") Object.assign(eintrag, { assigned_agent: { agent_id: wert } });
    else if (!trunk) Object.assign(eintrag, { [schluessel]: wert });
  }
  return eintrag;
}

export function erzeugeConvaiPfade() {
  const nummern = new Map();
  const geheimnisse = new Map();
  const zustand = { einstellungen: {} };

  const nummerLesen = ({ antwort, treffer }) => (nummern.has(treffer[1]) ? ok(antwort, nummern.get(treffer[1])) : unbekannt(antwort));
  const nummerAendern = ({ antwort, treffer, koerper }) => {
    const eintrag = nummern.get(treffer[1]);
    if (!eintrag) return unbekannt(antwort);
    return ok(antwort, uebernehme(eintrag, { ...koerper, phone_number_id: treffer[1] }));
  };
  const nummerLoeschen = ({ antwort, treffer }) => (nummern.delete(treffer[1]) ? ok(antwort, {}) : unbekannt(antwort));
  const nummerAnlegen = ({ antwort, koerper }) => {
    if (nummern.size >= HOECHSTENS_EINTRAEGE) return voll(antwort);
    const kennung = `phnum_${randomUUID()}`;
    nummern.set(kennung, uebernehme({}, { ...koerper, phone_number_id: kennung }));
    return ok(antwort, { phone_number_id: kennung });
  };
  const geheimnisAnlegen = ({ antwort, koerper }) => {
    if (geheimnisse.size >= HOECHSTENS_EINTRAEGE) return voll(antwort);
    const eintrag = { secret_id: `secret_${randomUUID()}`, name: String(koerper.name ?? "") };
    geheimnisse.set(eintrag.secret_id, eintrag);
    return ok(antwort, eintrag);
  };
  const geheimnisAendern = ({ antwort, treffer, koerper }) => {
    const eintrag = geheimnisse.get(treffer[1]);
    if (!eintrag) return unbekannt(antwort);
    if (koerper.name) Object.assign(eintrag, { name: String(koerper.name) });
    return ok(antwort, eintrag);
  };
  const geheimnisListe = ({ antwort, abfrage }) => ok(antwort, { secrets: [...geheimnisse.values()].filter((eintrag) => eintrag.name.includes(abfrage.get("search") ?? "")) });
  const einstellungenAendern = ({ antwort, koerper }) => ok(antwort, Object.assign(zustand, { einstellungen: { ...zustand.einstellungen, ...koerper } }).einstellungen);

  const ROUTEN = [
    ["GET", NUMMERN_MUSTER, ({ antwort }) => ok(antwort, [...nummern.values()])],
    ["POST", NUMMERN_MUSTER, nummerAnlegen],
    ["GET", NUMMER_MUSTER, nummerLesen],
    ["PATCH", NUMMER_MUSTER, nummerAendern],
    ["DELETE", NUMMER_MUSTER, nummerLoeschen],
    ["GET", EINSTELLUNGEN_MUSTER, ({ antwort }) => ok(antwort, zustand.einstellungen)],
    ["PATCH", EINSTELLUNGEN_MUSTER, einstellungenAendern],
    ["GET", GEHEIMNISSE_MUSTER, geheimnisListe],
    ["POST", GEHEIMNISSE_MUSTER, geheimnisAnlegen],
    ["PATCH", GEHEIMNIS_MUSTER, geheimnisAendern],
    ["GET", AGENT_MUSTER, ({ antwort, treffer }) => ok(antwort, { agent_id: treffer[1], name: "Ersatz-Agent", conversation_config: {} })],
  ];
  const finde = (methode, pfad) => ROUTEN.find(([art, muster]) => art === methode && muster.test(pfad));

  return {
    passt: (methode, pfad) => finde(methode, pfad) !== undefined,
    behandle({ methode, pfad, abfrage, roh, antwort }) {
      const [, muster, behandle] = finde(methode, pfad);
      return behandle({ antwort, abfrage, treffer: muster.exec(pfad), koerper: jsonVon(roh) });
    },
  };
}
