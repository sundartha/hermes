import { z } from "zod";
import { makeKeyedChainMutex } from "../utils/eingang.ts";
import type { StripeEreignisRegister } from "./stripe-ereignis-register.ts";

export interface SperreStore {
  stripeEreignisRegister?: StripeEreignisRegister | null | undefined;
}

const FUNKTION = z.instanceof(Function);
const imProzess: <T>(key: string, fn: () => Promise<T>) => Promise<T> = makeKeyedChainMutex();

export function nacheinanderJeSchluessel<T>(store: SperreStore, schluessel: string, arbeit: () => Promise<T>): Promise<T> {
  const register = store.stripeEreignisRegister;
  return imProzess(schluessel, async () => {
    if (!register || !FUNKTION.safeParse(register.mitSchluessel).success) return arbeit();
    return register.mitSchluessel(schluessel, arbeit);
  });
}
