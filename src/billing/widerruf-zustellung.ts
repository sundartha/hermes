import { jetztDatum } from "../utils/zeitquelle.ts";
import { fehlerKennung } from "./cancellation-mail.ts";
import type { WiderrufAblage } from "./widerruf-ablage.ts";
import type { Widerruf } from "./widerruf-erklaerung.ts";
import { bestaetigungsMail } from "./widerruf-mailtexte.ts";

export interface ZustellDienste {
  ablage: WiderrufAblage;
  mailer: { sendMail: (mail: { to: string; subject: string; text: string }) => Promise<unknown> } | null;
  publicUrl: string;
}

const LOG = "[widerruf]";

async function gelingt(schritt: string, id: string, arbeit: () => Promise<unknown>): Promise<boolean> {
  try {
    await arbeit();
    return true;
  } catch (err) {
    console.error(`${LOG} ${schritt} fehlgeschlagen id=${id}: ${fehlerKennung(err)}`);
    return false;
  }
}

export async function stelleZu({ ablage, mailer, publicUrl }: ZustellDienste, widerruf: Widerruf): Promise<boolean> {
  const { id, email } = widerruf;
  if (!mailer) {
    console.error(`${LOG} kein Mailversand eingerichtet, Bestaetigung offen id=${id}`);
    return false;
  }
  const verschickt = await gelingt("Eingangsbestaetigung", id, () =>
    mailer.sendMail({ to: email, ...bestaetigungsMail(widerruf, publicUrl) }),
  );
  if (verschickt) await gelingt("Vermerk zur Eingangsbestaetigung", id, () => ablage.alsBestaetigtMerken(id, jetztDatum()));
  return verschickt;
}
