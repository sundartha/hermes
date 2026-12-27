import assert from "node:assert/strict";

export async function anruferImFenster(speicher, tenantId, nummer) {
  await speicher.handyFensterOeffnen(tenantId);
  assert.equal(await speicher.handyAnruferMerken(tenantId, nummer), true, `Testaufbau: der Anruf von ${nummer} wurde für ${tenantId} nicht gemerkt`);
}

export async function eigeneNummerVerbinden(speicher, tenantId, nummer) {
  await anruferImFenster(speicher, tenantId, nummer);
  assert.equal(await speicher.handyBestaetigen(tenantId, nummer), true, `Testaufbau: ${nummer} wurde für ${tenantId} nicht gespeichert`);
}
