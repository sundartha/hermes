export type Begrenzer = <T>(arbeit: () => Promise<T>) => Promise<T>;

export function hoechstensGleichzeitig(grenze: number): Begrenzer {
  const wartend: (() => void)[] = [];
  let belegt = 0;

  function platzWeitergeben(): void {
    const naechste = wartend.shift();
    if (naechste) naechste();
    else belegt -= 1;
  }

  return async (arbeit) => {
    if (belegt < grenze) belegt += 1;
    else await new Promise<void>((resolve) => wartend.push(resolve));
    try {
      return await arbeit();
    } finally {
      platzWeitergeben();
    }
  };
}
