import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FEHLER = 500;
const KENNZEICHEN_DER_BEGRUESSUNG = "Hello, this is Hermes.";
const SPRACHCODE_IN_ANWEISUNG = /"([a-z]{2,3}(?:-[A-Za-z0-9]+)*)"/;

export const UEBERSETZER = Object.freeze({
  GUELTIG: "gueltig",
  FEHLER: "fehler",
  OHNE_WERKZEUG: "ohneWerkzeug",
  OHNE_OWNER: "ohneOwner",
});

export const PORTUGIESISCH = Object.freeze({
  kopf: "Olá, aqui fala o Hermes.",
  kiSatzMitName: "sou o assistente de IA de {owner} e vou resumir esta conversa para {name}.",
  kiSatzOhneName: "sou o assistente de IA de {owner} e vou resumir esta conversa para a pessoa que represento.",
  besitzer: "Olá, é o Hermes, o teu assistente de IA.",
  offenlegung: "Bom dia, fala um assistente de IA em nome de {owner}. Esta conversa será resumida para a pessoa que represento.",
  mailbox: "Deixo esta mensagem porque ninguém atendeu. {reason} Volto a tentar mais tarde. Adeus.",
  ersatz: "o meu mandante",
});

export const JAPANISCH = Object.freeze({
  kopf: "こんにちは、Hermesです。",
  kiSatzMitName: "{owner}のAIアシスタントです。{name}さんのためにこの会話を要約します。",
  kiSatzOhneName: "{owner}のAIアシスタントです。依頼人のためにこの会話を要約します。",
  besitzer: "こんにちは、Hermesです。あなたのAIアシスタントです。",
  offenlegung: "{owner}の代理でAIアシスタントがお電話しています。この会話は依頼人のために要約されます。",
  mailbox: "どなたも出られなかったため、メッセージを残します。{reason} 後ほどかけ直します。失礼します。",
  ersatz: "依頼人",
});

export const JAPANISCH_NAME_VOR_OWNER = Object.freeze({
  ...JAPANISCH,
  kiSatzMitName: "{name}さんのために、{owner}のAIアシスタントがこの会話を要約します。",
});

const NACH_ENGLISCHEM_SATZ = Object.freeze({
  "Hello, this is Hermes.": "kopf",
  "I am the AI assistant of {owner}, and I will summarise this conversation for {name}.": "kiSatzMitName",
  "I am the AI assistant of {owner}, and I will summarise this conversation for the person I represent.": "kiSatzOhneName",
  "Hey, it's Hermes, your AI assistant.": "besitzer",
  "Hello, this is an AI assistant calling on behalf of {owner}. This conversation will be summarised for the person I represent.": "offenlegung",
  "I am leaving this message because nobody picked up. {reason} I will try again later. Goodbye.": "mailbox",
  "its owner": "ersatz",
});

export const ENGLISCHE_SAETZE = Object.freeze(Object.keys(NACH_ENGLISCHEM_SATZ));

const textDerAnweisung = (system) => (Array.isArray(system) ? system.map((teil) => String(teil?.text ?? "")).join("\n") : String(system ?? ""));

function angefragteSaetze(anfrage) {
  const inhalt = (anfrage.messages ?? [])
    .map(({ content }) => (typeof content === "string" ? content : (content ?? []).map((teil) => teil?.text ?? "").join("")))
    .join("\n");
  try {
    const wert = JSON.parse(inhalt.slice(inhalt.indexOf("["), inhalt.lastIndexOf("]") + 1));
    return Array.isArray(wert) ? wert.filter((eintrag) => typeof eintrag === "string") : [];
  } catch {
    return [];
  }
}

function uebersetzung(saetze, { art, abweichend }) {
  const tabelle = { ...PORTUGIESISCH, ...abweichend };
  return Object.fromEntries(
    saetze.map((satz) => {
      const uebersetzt = tabelle[NACH_ENGLISCHEM_SATZ[satz]] ?? `[pt] ${satz}`;
      return [satz, art === UEBERSETZER.OHNE_OWNER ? uebersetzt.replace("{owner}", "") : uebersetzt];
    }),
  );
}

function antworte(res, status, koerper) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(koerper));
}

const FEHLERANTWORT = Object.freeze({ type: "error", error: { type: "api_error", message: "kaputt" } });
const ABGELEHNT = Object.freeze({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });

const zielspracheIn = (anfrage) => SPRACHCODE_IN_ANWEISUNG.exec(textDerAnweisung(anfrage.system))?.[1] ?? "unbekannt";

function modellAntwort(anfrage, saetze, verhalten) {
  const werkzeugName = anfrage.tool_choice?.name ?? anfrage.tools?.[0]?.name;
  const texte = uebersetzung(saetze, verhalten);
  const ohneWerkzeug = verhalten.art === UEBERSETZER.OHNE_WERKZEUG || !werkzeugName;
  return makeJsonMessage("msg_begruessung")([ohneWerkzeug ? text(JSON.stringify(texte)) : toolUse(werkzeugName, { texte })]);
}

export async function starteBegruessungsUebersetzer({ art = UEBERSETZER.GUELTIG, abweichend = {} } = {}) {
  const lage = { wahlenBisher: () => 0 };
  const begruessungsAnfragen = [];
  const server = await starteAnbieterServer(({ body, res }) => {
    const anfrage = JSON.parse(body);
    const saetze = angefragteSaetze(anfrage);
    if (!saetze.includes(KENNZEICHEN_DER_BEGRUESSUNG)) return antworte(res, HTTP_UNAUTHORIZED, ABGELEHNT);
    begruessungsAnfragen.push({ sprache: zielspracheIn(anfrage), saetze, wahlenVorher: lage.wahlenBisher() });
    if (art === UEBERSETZER.FEHLER) return antworte(res, HTTP_FEHLER, FEHLERANTWORT);
    return antworte(res, HTTP_OK, modellAntwort(anfrage, saetze, { art, abweichend }));
  });
  return {
    url: server.url,
    begruessungsAnfragen: () => [...begruessungsAnfragen],
    beobachteWahlen: (zaehler) => {
      lage.wahlenBisher = zaehler;
    },
    close: () => server.close(),
  };
}

export function wahlenAn(srv) {
  const { pfade } = srv.vorspannAttrappe;
  return pfade.filter((pfad) => pfad === "/v2/calls").length;
}
