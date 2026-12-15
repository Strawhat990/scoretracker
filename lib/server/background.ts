import "server-only";

interface VercelRequestContext {
  waitUntil?: (promise: Promise<unknown>) => void;
}

const REQUEST_CONTEXT_SYMBOL = Symbol.for("@vercel/request-context");

/**
 * Schedules non-blocking post-response work using Vercel's native `waitUntil`
 * when available, falling back to awaited execution locally and in unit tests
 * so serverless isolates never drop writes and tests remain deterministic.
 */
export async function runAfterResponse(task: () => Promise<unknown>): Promise<void> {
  if (process.env.NODE_ENV !== "test") {
    const store = (globalThis as Record<symbol, { get?: () => VercelRequestContext } | undefined>)[
      REQUEST_CONTEXT_SYMBOL
    ];
    const waitUntil = store?.get?.()?.waitUntil;
    if (typeof waitUntil === "function") {
      waitUntil(
        Promise.resolve()
          .then(task)
          .catch((err) => {
            console.error("Background task error:", err);
          })
      );
      return;
    }
  }

  await task();
}
