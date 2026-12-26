const { TEST_WELT, TEST_STAGING, TEST_ERSATZ } = process.env;
const UMGELENKT = { [TEST_STAGING]: `${TEST_WELT}/welt/staging`, [TEST_ERSATZ]: `${TEST_WELT}/welt/ersatz` };
const echtesFetch = globalThis.fetch;

globalThis.fetch = async (adresse, optionen) => {
  const { origin, pathname } = new URL(adresse);
  if (origin === TEST_WELT) return echtesFetch(adresse, optionen);
  if (!Object.hasOwn(UMGELENKT, origin)) throw new TypeError(`im Test nicht erlaubt: ${origin}`);
  return echtesFetch(`${UMGELENKT[origin]}${pathname}`, optionen);
};
