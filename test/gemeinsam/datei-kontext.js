import { after } from "node:test";

export function dateiKontext() {
  const ende = new AbortController();
  after(() => ende.abort());
  return { after, signal: ende.signal };
}

export function weltDerDatei(oeffne) {
  const bereit = Promise.withResolvers();
  const dateiende = Promise.withResolvers();
  let lauf;
  after(() => {
    dateiende.resolve();
    return lauf;
  });
  const kontext = { ...dateiKontext(), skip: () => bereit.resolve(null) };
  lauf = oeffne(kontext, (welt) => {
    bereit.resolve(welt);
    return dateiende.promise;
  }).then(() => bereit.resolve(null), bereit.reject);
  return bereit.promise;
}
