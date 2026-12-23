const WORTLAUT = Object.freeze({
  de:
    "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. " +
    "Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle " +
    "und mein Widerrufsrecht bei vollständiger Erfüllung erlischt. " +
    "Ich nutze Hermes privat, nicht für ein Unternehmen, " +
    "und stimme den [AGB](https://sundartha.com/agb) zu.",
  en:
    "I expressly request that Sundartha begins providing the service before the withdrawal period expires. " +
    "I understand that if I withdraw, I must pay a proportionate amount for the service provided up to that point, " +
    "and that my right of withdrawal expires once the service has been fully performed. " +
    "I use Hermes for private purposes, not for a business, " +
    "and I agree to the [Terms and Conditions](https://sundartha.com/legal/terms).",
});

export function bezahlseiteZustimmungText(sprache: "de" | "en"): string {
  return WORTLAUT[sprache];
}
