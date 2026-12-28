export async function* inPaketen<T>(eintraege: AsyncIterable<T>, groesse: number): AsyncGenerator<T[]> {
  let paket: T[] = [];
  for await (const eintrag of eintraege) {
    paket.push(eintrag);
    if (paket.length === groesse) {
      yield paket;
      paket = [];
    }
  }
  if (paket.length > 0) yield paket;
}
