export function zaehlend(runner) {
  const zaehler = { abfragen: 0 };
  return {
    zaehler,
    runner: {
      ...runner,
      withClient: (arbeit) =>
        runner.withClient((client) =>
          arbeit({
            ...client,
            query: (...args) => {
              zaehler.abfragen += 1;
              return client.query(...args);
            },
          }),
        ),
    },
  };
}

export async function abfragenWaehrend(zaehler, arbeit) {
  const vorher = zaehler.abfragen;
  const ergebnis = await arbeit();
  return { abfragen: zaehler.abfragen - vorher, ergebnis };
}

export function mitAbfrage(runner, abfrage) {
  return {
    withClient: (arbeit) =>
      runner.withClient((client) => arbeit({ ...client, query: (sql, werte) => abfrage(client, sql, werte) })),
  };
}
