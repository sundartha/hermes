const SPRACHCODE_IN_ANFUEHRUNGSZEICHEN = /"([a-z]{2,3}(?:-[A-Za-z0-9]+)*)"/;

export const textDerAnweisung = (system) =>
  Array.isArray(system) ? system.map((teil) => String(teil?.text ?? "")).join("\n") : String(system ?? "");

export const sprachcodeDerAnweisung = (system) => SPRACHCODE_IN_ANFUEHRUNGSZEICHEN.exec(textDerAnweisung(system))?.[1] ?? "unbekannt";

export function sprachcodeNachVorgabe(system, vorgabe) {
  const anweisung = textDerAnweisung(system);
  return anweisung.startsWith(vorgabe) ? sprachcodeDerAnweisung(anweisung.slice(vorgabe.length)) : "unbekannt";
}
