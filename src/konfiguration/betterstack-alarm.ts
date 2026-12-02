const BETTER_STACK_DOMAENEN = ["betterstack.com", "betteruptime.com"];
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/|$)/;

function gehoertZuBetterStack(adresse: string): boolean {
  if (LOOPBACK.test(adresse)) return true;
  if (!URL.canParse(adresse)) return false;
  const { protocol, hostname, username, password } = new URL(adresse);
  if (protocol !== "https:" || username || password) return false;
  return BETTER_STACK_DOMAENEN.some((domaene) => hostname === domaene || hostname.endsWith(`.${domaene}`));
}

export function leseBetterStackAlertUrl(env: { BETTERSTACK_ALERT_URL?: string | undefined }): string {
  const adresse = env.BETTERSTACK_ALERT_URL ?? "";
  if (!adresse || gehoertZuBetterStack(adresse)) return adresse;
  console.error(
    "[Konfiguration] BETTERSTACK_ALERT_URL zeigt nicht auf Better Stack (betterstack.com, betteruptime.com) " +
      "und gilt als fehlend - der Wert wird hier nie ausgegeben.",
  );
  return "";
}
