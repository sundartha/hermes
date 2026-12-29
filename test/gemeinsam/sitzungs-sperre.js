export function sitzungsSperre() {
  let frei = Promise.resolve();
  return async function ausleihen() {
    const vorgaenger = frei;
    let freigeben;
    frei = new Promise((erfuellen) => {
      freigeben = erfuellen;
    });
    await vorgaenger;
    return freigeben;
  };
}

export async function inAusleihe(ausleihen, arbeit) {
  let freigeben = await ausleihen();
  async function ohneAusleihe(warten) {
    freigeben();
    try {
      return await warten();
    } finally {
      freigeben = await ausleihen();
    }
  }
  try {
    return await arbeit(ohneAusleihe);
  } finally {
    freigeben();
  }
}
