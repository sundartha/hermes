const ANLASS_HOECHSTENS_ZEICHEN = 120;

const SPRACHEN = Object.freeze({
  de: { ichForm: /^ich\b/i, bruecke: "Es geht um Folgendes: ", ersatz: "Ich rufe an, um ein kurzes Anliegen zu klären." },
  en: { ichForm: /^i\b/i, bruecke: "Here's what I'm calling about: ", ersatz: "I am calling to sort out a small matter with you." },
  fr: { ichForm: /^(je\b|j')/i, bruecke: "Voici l'objet de mon appel : ", ersatz: "J'appelle pour régler une petite demande." },
});

export function satzAusAuftrag(auftrag, sprache = "de") {
  const texte = SPRACHEN[sprache] ?? SPRACHEN.de;
  const auftragKurz = String(auftrag).replace(/\s+/g, " ").trim();
  const ohneSatzende = auftragKurz.replace(/[.!]+$/, "").trim();
  if (!ohneSatzende || auftragKurz.endsWith("?")) return texte.ersatz;
  const satz = texte.ichForm.test(ohneSatzende) ? `${ohneSatzende}.` : `${texte.bruecke}${ohneSatzende}.`;
  return satz.length > ANLASS_HOECHSTENS_ZEICHEN || /[[\]{}]/.test(satz) ? texte.ersatz : satz;
}
