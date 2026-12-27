import type { GatesBestanden } from "../../src/anrufe/gates-bestanden.ts";
import type { WaehleAnruf } from "../../src/anrufe/routen/api-calls.ts";

type Anruf = Parameters<WaehleAnruf>[0];

export const ohneNachweisNichtAufrufbar: [Anruf] extends Parameters<WaehleAnruf> ? false : true = true;
export const mitNachweisAufrufbar: [Anruf, GatesBestanden] extends Parameters<WaehleAnruf> ? true : false = true;
export const nachweisNichtNachbildbar: Pick<GatesBestanden, keyof GatesBestanden> extends GatesBestanden ? false : true = true;
export const nachweisNichtBaubar: typeof GatesBestanden extends abstract new (...args: never) => unknown ? false : true = true;
