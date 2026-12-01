import { mock } from "node:test";

mock.timers.enable({ apis: ["Date"], now: Date.parse(process.env.NACHBUCHLAUF_JETZT) });
