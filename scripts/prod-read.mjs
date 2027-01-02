#!/usr/bin/env node
import { createPortalRunner } from "../src/kundenkonto/eingang.ts";
import { imMandantenArbeit } from "../src/store/eingang.ts";

export async function readAcrossTenants(readRows, { runner } = {}) {
  const active = runner ?? (await createPortalRunner());
  try {
    return await active.withClient(async (client) => {
      const tenants = (await client.query(`SELECT id FROM tenant`)).rows;
      const out = [];
      for (const t of tenants) {
        out.push(...(await imMandantenArbeit(client, { tenantId: t.id }, () => readRows(client, t.id))));
      }
      return out;
    });
  } finally {
    await active._pool?.end();
  }
}
