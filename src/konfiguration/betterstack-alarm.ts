import { alarmEingangArt } from "../begriffe/alarm-eingang.ts";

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
