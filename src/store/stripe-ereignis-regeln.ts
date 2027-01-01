import {
  STRIPE_EREIGNIS_WARTE_GRENZE_MS,
  STRIPE_EREIGNIS_WARTE_TAKT_MS,
} from "../begriffe/eingang.ts";

interface Warten<Zeile> {
  versuch: () => Promise<Zeile | undefined>;
  jetzt: () => number;
  schlafen: (ms: number) => Promise<unknown>;
}

export function istAbgelaufen(ende: number, jetzt: number): boolean {
  return jetzt >= ende;
}

export async function wartenBisFrei<Zeile>({ versuch, jetzt, schlafen }: Warten<Zeile>): Promise<Zeile> {
  const ende = jetzt() + STRIPE_EREIGNIS_WARTE_GRENZE_MS;
  for (;;) {
    const zeile = await versuch();
    if (zeile) return zeile;
    if (istAbgelaufen(ende, jetzt())) throw new Error("stripe event lock busy");
    await schlafen(STRIPE_EREIGNIS_WARTE_TAKT_MS);
  }
}
