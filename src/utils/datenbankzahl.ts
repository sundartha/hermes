import { z } from "zod";

export const DATENBANKZAHL = z.union([z.string(), z.number()]).transform(Number);
