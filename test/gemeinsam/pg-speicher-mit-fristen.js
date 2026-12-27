import { makePostgresFristen } from "../../src/store/eingang.js";
import { makePgTestStore } from "../pg-helpers.js";

export async function pgSpeicherMitAbfrageFristen() {
  const { store, runner } = await makePgTestStore();
  const fristen = makePostgresFristen(runner);
  Object.assign(store, {
    setzeAbfrageFrist: async (anfrage) => {
      await store.schreibvorgaengeAbwarten();
      return fristen.setzeAbfrage(anfrage);
    },
    fortschreibeFehlerserie: (anfrage) => fristen.fortschreibeFehlerserie(anfrage),
  });
  return store;
}
