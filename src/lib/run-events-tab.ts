// PR Q: this tab's one store of run events (run-events.ts), over the session memory and the API.
import { listAudit, scopedAudit } from "./api";
import { runEventStore } from "./run-events";
import { memory } from "./session";

export const runEvents = runEventStore(
  {
    scoped: (termId, runIds) => scopedAudit(termId, { runs: runIds }),
    since: (termId, since) => listAudit(termId, { since }),
  },
  {
    get: () => memory.runEvents,
    set: (h) => {
      memory.runEvents = h;
    },
  },
);
