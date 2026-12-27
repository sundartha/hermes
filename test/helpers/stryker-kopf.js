export const STRYKER_KOPF = [
  "function stryNS_9fa48() {",
  "  var g = typeof globalThis === 'object' && globalThis && globalThis.Math === Math && globalThis || new Function(\"return this\")();",
  "  var ns = g.__stryker__ || (g.__stryker__ = {});",
  "  if (ns.activeMutant === undefined && g.process && g.process.env && g.process.env.__STRYKER_ACTIVE_MUTANT__) {",
  "    ns.activeMutant = g.process.env.__STRYKER_ACTIVE_MUTANT__;",
  "  }",
  "  function retrieveNS() { return ns; }",
  "  stryNS_9fa48 = retrieveNS;",
  "  return retrieveNS();",
  "}",
  "stryNS_9fa48();",
  "function stryMutAct_9fa48(id) { return stryNS_9fa48().activeMutant === id; }",
].join("\n");
