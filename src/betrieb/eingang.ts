import { config } from "../config.ts";
import type { Laeufer } from "../kundendaten/eingang.ts";
import { macheAnrufStaende } from "./anrufstaende.ts";
import { macheKundenkennzahlen, type Kundenkennzahlen } from "./kundenkennzahlen-sql.ts";
import { macheTagessummen } from "./tagessummen-sql.ts";

export { makeBrevoMailer, verifyBrevoAccount } from "./brevo-mail.js";
export { makeSmtpMailer, buildTransporter } from "./smtp-mail.js";
export { probeMailBoot } from "./mail-boot-probe.js";
export { starteLebenszeichen } from "./lebenszeichen.js";

interface Speicherzugang {
  lesend: Laeufer;
  eigeneKennung: () => Promise<string>;
}

interface Betriebsdaten extends Kundenkennzahlen {
  anrufStaende: ReturnType<typeof macheAnrufStaende>;
  tagessummen: ReturnType<typeof macheTagessummen>;
}

export function macheBetriebsdaten({ lesend, eigeneKennung }: Speicherzugang): Betriebsdaten {
  const kennzahlen = macheKundenkennzahlen(lesend, { eigeneKennung, aufbewahrungTage: config.privacy.retentionDays });
  return {
    anrufStaende: macheAnrufStaende(lesend),
    tagessummen: macheTagessummen(lesend),
    kundenkennzahlen: kennzahlen.kundenkennzahlen,
    kundenkennzahlenFesthalten: kennzahlen.kundenkennzahlenFesthalten,
  };
}
