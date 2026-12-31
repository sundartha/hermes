import { z } from "zod";
import { KONTAKT_ADRESSE, WUENSCHE_SEITE, WUNSCH_MAX_ZEICHEN } from "../begriffe/eingang.ts";
import { fehlerKennung } from "../billing/eingang.ts";

const TEXT = z.string().min(1).max(WUNSCH_MAX_ZEICHEN);
const mitEinheitlichenZeilen = (text: string): string => text.replace(/\r\n/g, "\n").trim();

export const WUNSCH_TEXT = z.string().transform(mitEinheitlichenZeilen).pipe(TEXT);

export interface Hinweisversand {
  mailer: { sendMail: (mail: { to: string; subject: string; text: string }) => Promise<unknown> } | null;
  publicUrl: string;
}

export async function meldeEingang({ mailer, publicUrl }: Hinweisversand, { subject, einleitung }: { subject: string; einleitung: string }): Promise<void> {
  try {
    await mailer?.sendMail({ to: KONTAKT_ADRESSE, subject, text: `${einleitung}\n${publicUrl}${WUENSCHE_SEITE}` });
  } catch (err) {
    console.error(`[wunsch] gespeichert, Hinweis nicht verschickt: ${fehlerKennung(err)}`);
  }
}
