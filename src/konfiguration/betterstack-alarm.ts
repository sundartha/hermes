const BETTER_STACK_DOMAENEN = ["betterstack.com", "betteruptime.com"];
const SLACK_WEBHOOK_HOST = "hooks.slack.com";
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/|$)/;

export type AlarmEingangArt = "better-stack" | "slack";

export function alarmEingangArt(adresse: string): AlarmEingangArt | null {
  if (LOOPBACK.test(adresse)) return "better-stack";
  if (!URL.canParse(adresse)) return null;
  const { protocol, hostname, username, password, port, pathname } = new URL(adresse);
  if (protocol !== "https:" || username || password) return null;
  if (BETTER_STACK_DOMAENEN.some((domaene) => hostname === domaene || hostname.endsWith(`.${domaene}`))) {
    return "better-stack";
  }
  if (port === "" && hostname === SLACK_WEBHOOK_HOST && pathname.startsWith("/services/")) return "slack";
  return null;
}

export function leseBetterStackAlertUrl(env: { BETTERSTACK_ALERT_URL?: string | undefined }): string {
  const adresse = env.BETTERSTACK_ALERT_URL ?? "";
  if (!adresse || alarmEingangArt(adresse) !== null) return adresse;
  console.error(
    "[Konfiguration] BETTERSTACK_ALERT_URL zeigt nicht auf Better Stack (betterstack.com, betteruptime.com) " +
      "oder Slack (hooks.slack.com/services) " +
      "und gilt als fehlend - der Wert wird hier nie ausgegeben.",
  );
  return "";
}
