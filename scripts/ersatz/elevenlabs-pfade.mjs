import { randomUUID } from "node:crypto";

import { antworteJson, HOECHSTENS_EINTRAEGE, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_ZU_VIELE, findeInRouten, jsonVon, weg } from "./hilfe.mjs";

const NUMMERN_VORLAGE = "/v1/convai/phone-numbers";
const NUMMER_VORLAGE = "/v1/convai/phone-numbers/{phone_number_id}";
const EINSTELLUNGEN_VORLAGE = "/v1/convai/settings";
const GEHEIMNISSE_VORLAGE = "/v1/convai/secrets";
const GEHEIMNIS_VORLAGE = "/v1/convai/secrets/{secret_id}";
const AGENT_VORLAGE = "/v1/convai/agents/{agent_id}";
const MS_JE_SEKUNDE = 1000;

const unbekannt = (antwort) => antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { detail: "unbekannt" });
const voll = (antwort) => antworteJson(antwort, HTTP_ZU_VIELE, { detail: "Ersatz: Bestand voll" });
const ok = (antwort, koerper) => antworteJson(antwort, HTTP_OK, koerper);

const TRUNK_KONFIG = /^(.+_trunk)_config$/;
const AGENT_NAME = "Ersatz-Agent";
const GEHEIMNIS_ART = "stored";
const NUMMER_STANDARD = Object.freeze({ provider: "sip_trunk", livekit_stack: "standard" });
const TRUNK_STANDARD = Object.freeze({
  inbound_trunk: Object.freeze({ allowed_addresses: [], allowed_numbers: null, media_encryption: "allowed" }),
  outbound_trunk: Object.freeze({ address: "", media_encryption: "allowed", transport: "auto" }),
});
const keineNutzung = () => ({ agents: [], others: [], tools: [] });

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
    if (trunk && wert && typeof wert === "object") Object.assign(eintrag, { [trunk[1]]: trunkSicht(eintrag[trunk[1]] ?? TRUNK_STANDARD[trunk[1]], wert) });
    else if (schluessel === "agent_id") Object.assign(eintrag, { assigned_agent: { agent_id: wert, agent_name: AGENT_NAME } });
    else if (!trunk) Object.assign(eintrag, { [schluessel]: wert });
  }
  return eintrag;
}

export function erzeugeConvaiPfade() {
  const nummern = new Map();
  const geheimnisse = new Map();
  const zustand = { einstellungen: {} };
  const angelegt = Math.floor(Date.now() / MS_JE_SEKUNDE);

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
    nummern.set(kennung, uebernehme({ ...NUMMER_STANDARD }, { ...koerper, phone_number_id: kennung }));
    return ok(antwort, { phone_number_id: kennung });
  };
  const geheimnisAnlegen = ({ antwort, koerper }) => {
    if (geheimnisse.size >= HOECHSTENS_EINTRAEGE) return voll(antwort);
    const eintrag = { secret_id: `secret_${randomUUID()}`, name: String(koerper.name ?? ""), type: GEHEIMNIS_ART };
    geheimnisse.set(eintrag.secret_id, eintrag);
    return ok(antwort, eintrag);
  };
  const geheimnisAendern = ({ antwort, treffer, koerper }) => {
    const eintrag = geheimnisse.get(treffer[1]);
    if (!eintrag) return unbekannt(antwort);
    if (koerper.name) Object.assign(eintrag, { name: String(koerper.name) });
    return ok(antwort, eintrag);
  };
  const geheimnisListe = ({ antwort, abfrage }) => ok(antwort, { secrets: [...geheimnisse.values()].filter((eintrag) => eintrag.name.includes(abfrage.get("search") ?? "")).map((eintrag) => ({ ...eintrag, used_by: keineNutzung() })) });
  const einstellungenAendern = ({ antwort, koerper }) => ok(antwort, Object.assign(zustand, { einstellungen: { ...zustand.einstellungen, ...koerper } }).einstellungen);

  const agentLesen = ({ antwort, treffer }) =>
    ok(antwort, { agent_id: treffer[1], name: AGENT_NAME, conversation_config: {}, metadata: { created_at_unix_secs: angelegt, updated_at_unix_secs: angelegt } });

  const agentAendern = ({ antwort, treffer, koerper }) =>
    ok(antwort, { ...koerper, agent_id: treffer[1], name: koerper.name ?? AGENT_NAME, conversation_config: koerper.conversation_config ?? {}, metadata: { created_at_unix_secs: angelegt, updated_at_unix_secs: angelegt } });

  const ROUTEN = [
    [weg("GET", NUMMERN_VORLAGE), ({ antwort }) => ok(antwort, [...nummern.values()])],
    [weg("POST", NUMMERN_VORLAGE), nummerAnlegen],
    [weg("GET", NUMMER_VORLAGE), nummerLesen],
    [weg("PATCH", NUMMER_VORLAGE), nummerAendern],
    [weg("DELETE", NUMMER_VORLAGE), nummerLoeschen],
    [weg("GET", EINSTELLUNGEN_VORLAGE), ({ antwort }) => ok(antwort, zustand.einstellungen)],
    [weg("PATCH", EINSTELLUNGEN_VORLAGE), einstellungenAendern],
    [weg("GET", GEHEIMNISSE_VORLAGE), geheimnisListe],
    [weg("POST", GEHEIMNISSE_VORLAGE), geheimnisAnlegen],
    [weg("PATCH", GEHEIMNIS_VORLAGE), geheimnisAendern],
    [weg("GET", AGENT_VORLAGE), agentLesen],
    [weg("PATCH", AGENT_VORLAGE), agentAendern],
  ];
  const finde = findeInRouten(ROUTEN);

  return {
    wege: ROUTEN.map(([eintrag]) => eintrag),
    behandle({ methode, pfad, abfrage, roh, antwort }) {
      const { ziel, treffer } = finde(methode, pfad);
      return ziel({ antwort, abfrage, treffer, koerper: jsonVon(roh) });
    },
  };
}
