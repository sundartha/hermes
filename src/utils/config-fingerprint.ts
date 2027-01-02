import { createHash } from "node:crypto";

interface Achsen {
  safety: { allowedCountryCodes: readonly string[]; maxCallsPerHour: number };
  tenancy: { multiTenant: boolean };
  billing: { paymentCurrency: string };
}

const AXIS_SEPARATOR = "|";

export function configFingerprint(config: Achsen): string {
  const axes = [
    config.safety.allowedCountryCodes.join(","),
    config.safety.maxCallsPerHour,
    config.tenancy.multiTenant,
    config.billing.paymentCurrency,
  ];
  return createHash("sha256").update(axes.join(AXIS_SEPARATOR)).digest("hex");
}
