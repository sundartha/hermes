import { KONTAKT_ADRESSE } from "../begriffe/kontakt.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { fehlerKennung } from "./cancellation-mail.ts";
import type { OffenerWiderruf, WiderrufAblage } from "./widerruf-ablage.ts";
import type { Widerruf } from "./widerruf-erklaerung.ts";
import { bestaetigungsMail, meldungAnUns, rueckgaengigMeldung, type VertragsLage } from "./widerruf-mailtexte.ts";

export interface ZustellDienste {
  ablage: WiderrufAblage;
  mailer: { sendMail: (mail: { to: string; subject: string; text: string; html?: string }) => Promise<unknown> };
  leseAbo: (tenantId: string) => Promise<Omit<VertragsLage, "tenantId">>;
  publicUrl: string;
}

async function gelingt(schritt: string, id: string, arbeit: () => Promise<unknown>): Promise<boolean> {
  try {
    await arbeit();
    return true;
  } catch (err) {
    console.error(`[widerruf] ${schritt} fehlgeschlagen id=${id}: ${fehlerKennung(err)}`);
    return false;
  }
}

export async function bestaetigeEingang(
  { ablage, mailer, publicUrl }: ZustellDienste,
  widerruf: Widerruf,
): Promise<boolean> {
  const { id, email } = widerruf;
  const verschickt = await gelingt("Eingangsbestaetigung", id, () =>
    mailer.sendMail({ to: email, ...bestaetigungsMail(widerruf, publicUrl) }),
  );
  if (verschickt)
    await gelingt("Vermerk zur Eingangsbestaetigung", id, () => ablage.alsBestaetigtMerken(id, jetztDatum()));
  return verschickt;
}

export async function vertragsLage({ ablage, leseAbo }: ZustellDienste, email: string): Promise<VertragsLage | null> {
  const tenantId = await ablage.mandantZuEmail(email);
  return tenantId === null ? null : { tenantId, ...(await leseAbo(tenantId)) };
}

export async function meldeUns(dienste: ZustellDienste, widerruf: Widerruf, bestaetigt: boolean): Promise<void> {
  const { ablage, mailer } = dienste;
  const { id, email } = widerruf;
  const verschickt = await gelingt("Meldung an uns", id, async () => {
    const lage = await vertragsLage(dienste, email);
    await mailer.sendMail({ to: KONTAKT_ADRESSE, ...meldungAnUns(widerruf, { lage, bestaetigt }) });
  });
  if (verschickt) await gelingt("Vermerk zur Meldung an uns", id, () => ablage.alsGemeldetMerken(id, jetztDatum()));
}

export async function meldeRueckgaengig(dienste: ZustellDienste, widerruf: Widerruf): Promise<void> {
  const { ablage, mailer } = dienste;
  const { id, email } = widerruf;
  const verschickt = await gelingt("Meldung zum Rueckgaengigmachen", id, async () => {
    const lage = await vertragsLage(dienste, email);
    await mailer.sendMail({ to: KONTAKT_ADRESSE, ...rueckgaengigMeldung(widerruf, lage) });
  });
  if (verschickt)
    await gelingt("Vermerk zur Meldung zum Rueckgaengigmachen", id, () =>
      ablage.alsRueckgaengigGemeldetMerken(id, jetztDatum()),
    );
}

async function sendeNach(dienste: ZustellDienste, offen: OffenerWiderruf): Promise<void> {
  const { widerruf, gemeldet, rueckgaengig } = offen;
  if (rueckgaengig) return meldeRueckgaengig(dienste, widerruf);
  const bestaetigt = offen.bestaetigt || (await bestaetigeEingang(dienste, widerruf));
  if (!gemeldet) await meldeUns(dienste, widerruf, bestaetigt);
}

export async function widerrufLauf(dienste: ZustellDienste): Promise<void> {
  const { ablage } = dienste;
  const laufBeginn = jetztDatum();
  let offen = await ablage.naechsteOffene(laufBeginn, jetztDatum());
  while (offen) {
    await sendeNach(dienste, offen);
    offen = await ablage.naechsteOffene(laufBeginn, jetztDatum());
  }
  await ablage.abgelaufeneLoeschen(jetztDatum());
}
