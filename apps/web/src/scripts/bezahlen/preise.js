function preisDanach(monat, naechsteAbbuchung) {
  const rabatt = monat.discountAmounts?.[0];
  if (!rabatt) return null;
  const { recurring: dauer } = rabatt;
  const dauerhaft = dauer?.type === "forever";
  const preisOhneRabatt = monat.subtotal;
  const spaeter = dauerhaft ? naechsteAbbuchung.total : preisOhneRabatt;
  if (spaeter.minorUnitsAmount === monat.total.minorUnitsAmount) return null;
  const rabattMonate = dauerhaft ? null : (dauer?.durationInMonths ?? 1);
  return { betrag: spaeter.amount, abMonat: (rabattMonate ?? 1) + 1, rabattMonate };
}

export function betraege({ lineItems, total, recurring }) {
  const monat = lineItems.filter((posten) => posten.recurring);
  const setup = lineItems.filter((posten) => !posten.recurring);
  if (monat.length !== 1 || setup.length !== 1) return null;
  return {
    betragMonat: monat[0].total.amount,
    betragSetup: setup[0].total.amount,
    betragHeute: total.total.amount,
    danach: preisDanach(monat[0], recurring?.dueNext),
  };
}
