import { antworteJson, HTTP_FEHLER, HTTP_OK, jsonVon, weg } from "./hilfe.mjs";

const NACHRICHTEN_PFAD = "/v1/messages";
const NUTZUNG = Object.freeze({ input_tokens: 10, output_tokens: 5 });
const FESTER_SATZ = "Das ist eine Antwort des Ersatzes.";
const PLATZHALTER = "Ersatz";
const BEVORZUGTES_WERKZEUG = "hintergrund";
const ZUSAMMENFASSUNG = "Der Anrufer hat den Termin am Donnerstag bestaetigt.";
let zaehler = 0;

const textVon = (inhalt) =>
  typeof inhalt === "string" ? inhalt : (inhalt ?? []).filter((block) => block.type === "text").map((block) => block.text).join("");

const systemVon = (system) => textVon(system);
const letzteNutzerNachricht = (nachrichten) => textVon((nachrichten ?? []).filter((eintrag) => eintrag.role === "user").at(-1)?.content);

function platzhalterFuer(schema) {
  const art = schema?.type;
  if (art === "array") return [PLATZHALTER];
  if (art === "object") return {};
  if (art === "number" || art === "integer") return 1;
  if (art === "boolean") return true;
  return PLATZHALTER;
}

function jsonOderNull(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function uebersetzung(nutzerText, schema) {
  const gelesen = jsonOderNull(nutzerText);
  if (schema.type === "array") return Array.isArray(gelesen) ? gelesen.map((text) => ({ original: text, translation: text })) : [];
  if (Array.isArray(gelesen)) return Object.fromEntries(gelesen.filter((text) => typeof text === "string").map((text) => [text, text]));
  if (gelesen && typeof gelesen === "object") return Object.fromEntries(Object.entries(gelesen).map(([schluessel, wert]) => [schluessel, typeof wert === "string" ? wert : schluessel]));
  return {};
}

function werkzeugEingabe(werkzeug, nutzerText) {
  const eigenschaften = werkzeug.input_schema?.properties ?? {};
  const eingabe = Object.fromEntries((werkzeug.input_schema?.required ?? []).map((feld) => [feld, platzhalterFuer(eigenschaften[feld])]));
  if ("texte" in eigenschaften) eingabe.texte = uebersetzung(nutzerText, eigenschaften.texte);
  return eingabe;
}

function erzwungenesWerkzeug({ tool_choice: wahl, tools: werkzeuge = [] }) {
  const benannt = (name) => werkzeuge.find((kandidat) => kandidat.name === name);
  if (wahl?.type === "tool") return benannt(wahl.name);
  if (wahl?.type === "any") return benannt(BEVORZUGTES_WERKZEUG) ?? werkzeuge.at(-1);
  return undefined;
}

const verlangtFehlendesWerkzeug = (koerper) => {
  const wahl = koerper.tool_choice;
  if (wahl?.type === "any") return !koerper.tools?.length;
  return wahl?.type === "tool" && !koerper.tools?.some((werkzeug) => werkzeug.name === wahl.name);
};

function bloeckeFuer(koerper) {
  const nutzerText = letzteNutzerNachricht(koerper.messages);
  const werkzeug = erzwungenesWerkzeug(koerper);
  if (werkzeug) return [{ type: "tool_use", id: `toolu_ersatz_${(zaehler += 1)}`, name: werkzeug.name, input: werkzeugEingabe(werkzeug, nutzerText) }];
  const text = systemVon(koerper.system).includes('"summary"') ? JSON.stringify({ summary: ZUSAMMENFASSUNG, reached: "person", next_steps: [] }) : FESTER_SATZ;
  return [{ type: "text", text }];
}

function nachricht(koerper, bloecke) {
  return {
    id: `msg_ersatz_${(zaehler += 1)}`,
    type: "message",
    role: "assistant",
    model: koerper.model ?? "claude-ersatz",
    content: bloecke,
    stop_reason: bloecke.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: NUTZUNG,
  };
}

const ereignis = (antwort, typ, daten) => antwort.write(`event: ${typ}\ndata: ${JSON.stringify({ type: typ, ...daten })}\n\n`);

function beginneBlock(antwort, index, block) {
  if (block.type === "text") {
    ereignis(antwort, "content_block_start", { index, content_block: { type: "text", text: "" } });
    ereignis(antwort, "content_block_delta", { index, delta: { type: "text_delta", text: block.text } });
    return;
  }
  ereignis(antwort, "content_block_start", { index, content_block: { ...block, input: {} } });
  ereignis(antwort, "content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
}

function streame(antwort, koerper, bloecke) {
  const ganz = nachricht(koerper, bloecke);
  antwort.writeHead(HTTP_OK, { "content-type": "text/event-stream" });
  ereignis(antwort, "message_start", { message: { ...ganz, content: [], usage: { ...NUTZUNG, output_tokens: 1 } } });
  bloecke.forEach((block, index) => {
    beginneBlock(antwort, index, block);
    ereignis(antwort, "content_block_stop", { index });
  });
  ereignis(antwort, "message_delta", { delta: { stop_reason: ganz.stop_reason, stop_sequence: null }, usage: { output_tokens: NUTZUNG.output_tokens } });
  ereignis(antwort, "message_stop", {});
  antwort.end();
}

export function erzeugeAnthropic() {
  return {
    name: "anthropic",
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { type: "error", error: { type: "api_error", message: "Ersatz: erfundener Fehler" } }),
    wege: [weg("POST", NACHRICHTEN_PFAD)],
    behandle({ roh, antwort, nichtUmgesetzt }) {
      const koerper = jsonVon(roh);
      if (verlangtFehlendesWerkzeug(koerper)) return nichtUmgesetzt();
      const bloecke = bloeckeFuer(koerper);
      if (koerper.stream === true) return streame(antwort, koerper, bloecke);
      return antworteJson(antwort, HTTP_OK, nachricht(koerper, bloecke));
    },
  };
}
