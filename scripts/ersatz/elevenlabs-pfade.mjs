import { randomUUID } from "node:crypto";

import { ausgangsTrunkKoerper } from "../../src/nummern/ausgangs-trunk.ts";
import { antworteJson, HOECHSTENS_EINTRAEGE, HOECHSTENS_KUNDEN, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_ZU_VIELE, findeInRouten, jsonVon, weg } from "./hilfe.mjs";

const NUMMERN_VORLAGE = "/v1/convai/phone-numbers";
const NUMMER_VORLAGE = "/v1/convai/phone-numbers/{phone_number_id}";
const EINSTELLUNGEN_VORLAGE = "/v1/convai/settings";
const GEHEIMNISSE_VORLAGE = "/v1/convai/secrets";
const GEHEIMNIS_VORLAGE = "/v1/convai/secrets/{secret_id}";
const AGENT_VORLAGE = "/v1/convai/agents/{agent_id}";
const AUFTRAG_VORLAGE = "/v1/convai/sip-trunk/outbound-call";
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

const VERGEBENE_KENNUNG = /^phnum_[0-9a-f-]+_(\d+)$/;
const FRUEHERER_ZUGANG = "ersatz";
const FRUEHERER_AUSGANG = Object.freeze({
  ...ausgangsTrunkKoerper({ benutzer: FRUEHERER_ZUGANG, passwort: FRUEHERER_ZUGANG }).outbound_trunk_config,
  credentials: Object.freeze({ password: FRUEHERER_ZUGANG }),
});

const neueKennung = (rufnummer) => `phnum_${randomUUID()}_${String(rufnummer ?? "").replaceAll(/\D/g, "")}`;

function ausFruehererLaufzeit(kennung) {
  const [, ziffern] = VERGEBENE_KENNUNG.exec(kennung) ?? [];
  if (!ziffern) return undefined;
  return uebernehme({ ...NUMMER_STANDARD }, { phone_number_id: kennung, phone_number: `+${ziffern}`, outbound_trunk_config: FRUEHERER_AUSGANG });
}

export function erzeugeConvaiPfade(nummernabfragen, beauftrage) {
  const nummern = new Map();
  const geloescht = new Set();
  const geheimnisse = new Map();
  const angelegt = Math.floor(Date.now() / MS_JE_SEKUNDE);

  const findeNummer = (kennung) => nummern.get(kennung) ?? (geloescht.has(kennung) ? undefined : ausFruehererLaufzeit(kennung));

  const nummerLesen = ({ antwort, treffer }) => {
    nummernabfragen.zaehle();
    const eintrag = findeNummer(treffer[1]);
    return eintrag ? ok(antwort, eintrag) : unbekannt(antwort);
  };
  const nummerAendern = ({ antwort, treffer, koerper }) => {
    const eintrag = findeNummer(treffer[1]);
    if (!eintrag) return unbekannt(antwort);
    nummern.set(treffer[1], eintrag);
    return ok(antwort, uebernehme(eintrag, { ...koerper, phone_number_id: treffer[1] }));
  };
  const nummernListe = ({ antwort }) => {
    nummernabfragen.zaehle();
    return ok(antwort, [...nummern.values()]);
  };
  const nummerLoeschen = ({ antwort, treffer }) => {
    if (!findeNummer(treffer[1])) return unbekannt(antwort);
    nummern.delete(treffer[1]);
    geloescht.add(treffer[1]);
    return ok(antwort, {});
  };
  const nummerAnlegen = ({ antwort, koerper }) => {
    if (nummern.size >= HOECHSTENS_KUNDEN) return voll(antwort);
    const kennung = neueKennung(koerper.phone_number);
    nummern.set(kennung, uebernehme({ ...NUMMER_STANDARD }, { ...koerper, phone_number_id: kennung }));
    return ok(antwort, { phone_number_id: kennung });
  };
  const anrufBeauftragen = ({ antwort, koerper }) => {
    const nummer = findeNummer(String(koerper.agent_phone_number_id));
    return nummer ? beauftrage({ von: nummer.phone_number, koerper, antwort }) : unbekannt(antwort);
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

  const agentLesen = ({ antwort, treffer }) =>
    ok(antwort, { agent_id: treffer[1], name: AGENT_NAME, conversation_config: {}, metadata: { created_at_unix_secs: angelegt, updated_at_unix_secs: angelegt } });

  const agentAendern = ({ antwort, treffer, koerper }) =>
    ok(antwort, { ...koerper, agent_id: treffer[1], name: koerper.name ?? AGENT_NAME, conversation_config: koerper.conversation_config ?? {}, metadata: { created_at_unix_secs: angelegt, updated_at_unix_secs: angelegt } });

  const ROUTEN = [
    [weg("GET", NUMMERN_VORLAGE), nummernListe],
    [weg("POST", NUMMERN_VORLAGE), nummerAnlegen],
    [weg("GET", NUMMER_VORLAGE), nummerLesen],
    [weg("PATCH", NUMMER_VORLAGE), nummerAendern],
    [weg("DELETE", NUMMER_VORLAGE), nummerLoeschen],
    [weg("POST", AUFTRAG_VORLAGE), anrufBeauftragen],
    [weg("GET", EINSTELLUNGEN_VORLAGE), ({ antwort }) => ok(antwort, {})],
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
