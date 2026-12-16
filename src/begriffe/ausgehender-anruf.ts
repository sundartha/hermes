import crypto from "node:crypto";

export function openingLineHash(line: string): string {
  return crypto.createHash("sha256").update(line, "utf8").digest("hex");
}

export const FROM_SOURCE = Object.freeze({
  TENANT_DID: "tenant_did",
  PROVIDER_MEASURED: "provider_measured",
});
