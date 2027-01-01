import { handleProvisionJob } from "../../src/nummern/eingang.ts";
import { speicherMitNummern } from "../pg-helpers.js";

export function kaufAn(store) {
  return async ({ numberId, tenantId }, deps) => {
    const auftrag = { idempotencyKey: `provision_${numberId}`, payload: { numberId, tenantId } };
    const { number } = await store.kaufstand({ ...auftrag.payload, idempotencyKey: auftrag.idempotencyKey });
    return handleProvisionJob(store, auftrag, { ...deps, number });
  };
}

export async function nummerZumKaufen({ numberId = "num_kauf", tenantId = "t_user1", country = "US" } = {}) {
  const { store, db } = await speicherMitNummern({ numbers: [{ id: numberId, tenantId, status: "provisioning", country }] });
  const kaufe = kaufAn(store);
  return {
    store,
    db,
    numberId,
    kaufen: (deps) => kaufe({ numberId, tenantId }, deps),
    nummer: async () => (await store.nummernbildVon(tenantId)).numbers.find(({ id }) => id === numberId),
  };
}
