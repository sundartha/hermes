import { makeJsonMessage, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { sprachcodeDerAnweisung } from "../helpers/sprachcode-der-anweisung.js";
import { ungueltigesWerkzeugschema, uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { seedCall } from "../helpers.js";

const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const HTTP_UNGUELTIG = 400;

const ZUSAMMENFASSUNG = "The dental office moved the appointment to Thursday.";
export const ZUSAGE = "The office will hold the slot at ten.";
const SCHRITT_KUNDE = "Confirm the new appointment.";
const SCHRITT_PRAXIS = "Send a reminder by email.";
export const VIER_TEXTE = [ZUSAMMENFASSUNG, ZUSAGE, SCHRITT_KUNDE, SCHRITT_PRAXIS];

export const DEUTSCH = Object.freeze({
  [ZUSAMMENFASSUNG]: "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.",
  [ZUSAGE]: "Die Praxis hält den Platz um zehn Uhr frei.",
  [SCHRITT_KUNDE]: "Den neuen Termin bestätigen.",
  [SCHRITT_PRAXIS]: "Eine Erinnerung per E-Mail schicken.",
});

const ENGLISCH = Object.freeze(Object.fromEntries(Object.entries(DEUTSCH).map(([englisch, deutsch]) => [deutsch, englisch])));

export const WOERTERBUCH = Object.freeze({ de: DEUTSCH, en: ENGLISCH });

const ERGEBNISTEXTE = new Set(Object.entries(DEUTSCH).flat());

export const eingehenderAnruf = (id, { zusage = ZUSAGE, schritt = SCHRITT_KUNDE, ...felder } = {}) =>
  seedCall({
    id,
    direction: "inbound",
    language: "en",
    status: "completed",
    startedAt: "2026-12-24T09:00:00.000Z",
    answeredAt: "2026-12-24T09:00:00.000Z",
    endedAt: "2026-12-24T09:05:00.000Z",
    summary: ZUSAMMENFASSUNG,
    result: {
      reached: "person",
      counterpartyAnswer: { kind: "agreed", text: zusage },
      nextSteps: [
        { who: "customer", what: schritt, until: "2026-12-28" },
        { who: "counterparty", what: SCHRITT_PRAXIS, until: null },
      ],
    },
    ...felder,
  });

function angefragteTexte({ messages: [{ content }] }) {
  return JSON.parse(typeof content === "string" ? content : content.map(({ text }) => text).join(""));
}

export const deutschGespeichert = (id, felder = {}) => {
  const anruf = eingehenderAnruf(id, { ...felder, language: "de" });
  const { counterpartyAnswer: antwort, nextSteps: schritte } = anruf.result;
  return {
    ...anruf,
    summary: DEUTSCH[anruf.summary],
    result: {
      ...anruf.result,
      counterpartyAnswer: { ...antwort, text: DEUTSCH[antwort.text] },
      nextSteps: schritte.map((schritt) => ({ ...schritt, what: DEUTSCH[schritt.what] })),
    },
  };
};

export const unveraendert = (texte) => texte;

export async function starteUebersetzer() {
  const lage = { ergebnisseScheitern: false, verforme: unveraendert, woerterbuch: WOERTERBUCH, gehalten: null, haeltFest: () => true };
  const abgebrochen = [];
  const server = await starteAnbieterServer(({ body, res, vermerke }) => {
    res.on("close", () => {
      if (!res.writableEnded) abgebrochen.push(body);
    });
    const anfrage = JSON.parse(body);
    const texte = angefragteTexte(anfrage);
    const sprache = sprachcodeDerAnweisung(anfrage.system);
    const schemaFehler = ungueltigesWerkzeugschema(anfrage);
    const istErgebnis = texte.some((text) => ERGEBNISTEXTE.has(text));
    const antworte = () => {
      if (schemaFehler) {
        res.writeHead(HTTP_UNGUELTIG, { "content-type": "application/json" });
        return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `tools.${schemaFehler.name}: input_schema is not valid JSON Schema (draft 2020-12)` } }));
      }
      const scheitert = istErgebnis && lage.ergebnisseScheitern;
      res.writeHead(scheitert ? HTTP_FEHLER : HTTP_OK, { "content-type": "application/json" });
      if (scheitert) return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "kaputt" } }));
      const uebersetzt = uebersetzungNachSchema(anfrage, texte, (text) => lage.woerterbuch[sprache]?.[text] ?? `«${sprache}» ${text}`);
      const antwort = toolUse(anfrage.tool_choice.name, { texte: Array.isArray(uebersetzt) ? lage.verforme(uebersetzt) : uebersetzt });
      return res.end(JSON.stringify(makeJsonMessage("msg_uebersetzung")([antwort])));
    };
    if (istErgebnis && lage.gehalten && lage.haeltFest(texte)) lage.gehalten.push(antworte);
    else antworte();
    vermerke({ texte, sprache, istErgebnis, body });
  });
  return Object.assign(server, {
    lage,
    abgebrocheneAnfragen: () => abgebrochen.length,
    ergebnisAnfragen: () => server.anfragen.filter(({ istErgebnis }) => istErgebnis),
    ergebnisAnfragenAuf: (gesucht) => server.anfragen.filter(({ istErgebnis, sprache }) => istErgebnis && sprache === gesucht),
    beantworteWartende() {
      const wartend = lage.gehalten;
      lage.gehalten = [];
      for (const antworte of wartend) antworte();
    },
    freigeben() {
      const wartend = lage.gehalten ?? [];
      lage.gehalten = null;
      for (const antworte of wartend) antworte();
    },
  });
}
