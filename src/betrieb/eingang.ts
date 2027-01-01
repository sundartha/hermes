import { config } from "../config.ts";
import type { Laeufer } from "../kundendaten/eingang.ts";
import type { Zeitplaner } from "../utils/eingang.ts";
import { macheAnrufpauseSql } from "./anrufpause-sql.ts";
import { macheKundenkennzahlen, type Kundenkennzahlen } from "./kundenkennzahlen-sql.ts";
import { macheTagessummen } from "./tagessummen-sql.ts";
import { leiteSchluesselAb, makeWebhookZustellung, planeLoeschtakt, type WebhookZustellung } from "./webhook-zustellung.ts";

export { makeBrevoMailer, verifyBrevoAccount } from "./brevo-mail.ts";
export { makeSmtpMailer, buildTransporter } from "./smtp-mail.ts";
export { probeMailBoot } from "./mail-boot-probe.ts";
export { starteLebenszeichen } from "./lebenszeichen.ts";

interface Speicherzugang {
  lesend: Laeufer;
  schreibend: Laeufer;
  eigeneKennung: () => Promise<string>;
}

interface Betriebsdaten extends Kundenkennzahlen {
  tagessummen: ReturnType<typeof macheTagessummen>;
  anrufpauseGelesen: () => Promise<boolean>;
  setzeAnrufpause: (an: boolean) => Promise<boolean>;
  webhookZustellung: WebhookZustellung | null;
  starteZustellungsLoeschtakt: (zeitplan: Zeitplaner) => Promise<void>;
}

export function macheBetriebsdaten({ lesend, schreibend, eigeneKennung }: Speicherzugang): Betriebsdaten {
  const kennzahlen = macheKundenkennzahlen(lesend, { eigeneKennung, aufbewahrungTage: config.privacy.retentionDays });
  const anrufpause = macheAnrufpauseSql({ lesend, schreibend });
  const schluessel = leiteSchluesselAb(config.auth.webhookZustellungSecret);
  const webhookZustellung = schluessel ? makeWebhookZustellung({ runner: schreibend, schluessel }) : null;
  return {
    tagessummen: macheTagessummen(lesend),
    kundenkennzahlen: kennzahlen.kundenkennzahlen,
    kundenkennzahlenFesthalten: kennzahlen.kundenkennzahlenFesthalten,
    anrufpauseGelesen: anrufpause.lesen,
    setzeAnrufpause: anrufpause.schreiben,
    webhookZustellung,
    starteZustellungsLoeschtakt: (zeitplan) =>
      planeLoeschtakt({
        zeitplan,
        runner: lesend,
        taktMs: config.store.webhookZustellungLoeschtaktMs,
        mitAblage: Boolean(webhookZustellung),
      }),
  };
}
