import { z } from "zod";
import { makeKeyedChainMutex } from "../utils/eingang.ts";

interface Register {
  mitSchluessel: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
}

export interface SperreStore {
  stripeEreignisRegister?: Register | null | undefined;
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
