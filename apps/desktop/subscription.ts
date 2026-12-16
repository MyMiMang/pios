import { CompanyError } from "../../packages/company/src/index.ts";

type OnChange = (callback: () => void) => () => void;

/** One authenticated, bounded subscription yields one signed page, then the client advances its cursor. */
export function subscription() {
  let active = 0;
  return function wait<Page>(ms = 0, signal: AbortSignal | undefined, subscribe: OnChange,
    read: () => Page, available: (value: Page) => boolean): Page | Promise<Page> {
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 25_000) throw new CompanyError("bad_request", "Invalid wait");
    const first = read();
    if (!ms || available(first)) return first;
    if (active >= 12) throw new CompanyError("busy", "Too many subscriptions");
    signal?.throwIfAborted();
    return new Promise<Page>((resolve, reject) => {
      let done = false;
      function leave() {
        done = true;
        active--;
        clearTimeout(deadline);
        unsubscribe();
        signal?.removeEventListener("abort", abort);
      }
      function abort() {
        if (done) return;
        leave();
        reject(new CompanyError("unavailable", "Client left"));
      }
      function changed(expired = false) {
        if (done) return;
        try {
          const page = read();
          if (expired || available(page)) {
            leave();
            resolve(page);
          }
        } catch (error) {
          leave();
          reject(error);
        }
      }
      // Both the initial read and subscription registration are synchronous on this writer.
      const unsubscribe = subscribe(changed);
      const deadline = setTimeout(() => changed(true), ms);
      active++;
      signal?.addEventListener("abort", abort, { once: true });
    });
  };
}
