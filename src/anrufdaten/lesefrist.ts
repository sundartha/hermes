import { config } from "../config.ts";
import { macheLesefrist } from "../store/eingang.ts";

export const { anlegenAbwarten, lesefristMs, mitLeseFristWarten } = macheLesefrist(config.store);
