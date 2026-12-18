export const KUNDE_OHNE_RESTMINUTEN = "t_kunde_ohne_restminuten";

export const MEHRERE_MANDANTEN_ENV = Object.freeze({ MULTI_TENANT: "true" });

export function nummerAnKundenOhneRestminuten(bestand, e164, { ownerName = "Kunde ohne Restminuten" } = {}) {
  const nummer = bestand.numbers.find((eintrag) => eintrag.e164 === e164);
  if (!nummer) throw new Error(`Testaufbau: keine Nummer ${e164} in der Saat`);
  bestand.tenants.push({
    id: KUNDE_OHNE_RESTMINUTEN,
    status: "active",
    idpSubject: "sub-ohne-restminuten",
    ownerName,
    kycLevel: "card",
  });
  nummer.tenantId = KUNDE_OHNE_RESTMINUTEN;
  return bestand;
}
