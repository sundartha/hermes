import { after, before, describe, test } from "node:test";

const TO_TOP = `scrollTo({ top: 0, behavior: "instant" })`;

const keyOf = (options) => JSON.stringify(Object.entries(options).sort(([one], [other]) => one.localeCompare(other)));

function nameOf({ path, width, height, browserLanguage, lang, touch, reducedMotion, scripts }) {
  const size = width && `${width}×${height}`;
  return [path, size, browserLanguage, lang, touch && "Touchscreen", reducedMotion && "weniger Bewegung", scripts === false && "ohne JavaScript"].filter(Boolean).join(", ") || "übliche Größe";
}

export function sharedPages(openPage) {
  const pages = new Map();

  function onShared(name, options, check) {
    const key = keyOf(options);
    if (!pages.has(key)) pages.set(key, { options, checks: [] });
    pages.get(key).checks.push({ name, check });
  }

  function describePages(lastChecks = {}) {
    for (const { options, checks } of pages.values()) {
      describe(`Eine geöffnete Seite: ${nameOf(options)}`, () => {
        let tab;

        before(async () => {
          tab = await openPage(options);
        });

        after(() => tab?.close());

        for (const { name, check } of checks) {
          test(name, async () => {
            await tab.evaluate(TO_TOP);
            await tab.settle();
            await check(tab);
          });
        }

        for (const [name, check] of Object.entries(lastChecks)) test(`${nameOf(options)}: ${name}`, () => check(tab));
      });
    }
  }

  return { onShared, describePages };
}
