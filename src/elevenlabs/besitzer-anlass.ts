interface BesitzerAnlassEingabe {
  ownerOpening: (firstName: string) => string;
  firstName: string;
  openingLine: string;
}

export function besitzerAnlassEroeffnung({ ownerOpening, firstName, openingLine }: BesitzerAnlassEingabe): string {
  const begruessung = ownerOpening(firstName);
  return begruessung ? `${begruessung} ${openingLine}` : "";
}
