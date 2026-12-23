export const HOECHSTZAHL = Object.freeze({
  de: /höchstens|maximal|\b(?:nur|genau) (?:ein|zwei|drei)mal|\b(?:ein|zwei|drei)mal (?:je|pro) (?:Anruf|Gespräch)/i,
  en: /at most|no more than|\bup to (?:\d+|two|three) (?:times|questions)|\b(?:only|exactly) (?:once|twice)|\b(?:once|twice|times) per (?:call|conversation)/i,
  fr: /au maximum|au plus|\bqu'une (?:seule )?fois|\b(?:une|deux|trois) fois (?:au maximum )?par (?:appel|conversation)/i,
});
