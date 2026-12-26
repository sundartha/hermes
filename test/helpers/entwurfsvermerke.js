const ENTWURFSVERMERKE = Object.freeze([
  /\[\s*(?:OFFEN|OPEN)\b[^\]]*\]?/gi,
  /Dieser Entwurf|This draft/gi,
  /Hinweis zu diesem Text|Note on this text/gi,
  /Platzhalter|placeholder|(?:ergaenzt|ergänzt) der finale|liefert (?:der Owner|Sundartha)/gi,
  /in Gründung|being founded/gi,
]);

export const entwurfsvermerkeIn = (text) => ENTWURFSVERMERKE.flatMap((muster) => text.match(muster) ?? []);
