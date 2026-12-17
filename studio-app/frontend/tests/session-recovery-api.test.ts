import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BOOTSTRAP = "/api/v1/system/bootstrap";
const OLD_NONCE = "session-before-restart";
const NEW_NONCE = "session-after-restart";

type Client = typeof import("../src/api/client");
type Call = {
  url: string;
  options: RequestInit & { headers: Headers };
};
type FetchHandler = (call: Call) => Response | Promise<Response>;

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function ok(data: unknown = { saved: true }, status = 200) {
  return new Response(JSON.stringify({ data }), { status });
}

function failure(status = 403, code = "NONCE_REQUIRED", requestId = "rejected-write") {
  return new Response(JSON.stringify({
    error: { code, message: `Rejected: ${code}`, retryable: true, details: {} },
    requestId,
  }), { status });
}

// Attach both handlers immediately so a deliberately held concurrent rejection
// never becomes an unhandled rejection while another request is being checked.
function outcome<T>(promise: Promise<T>) {
  return promise.then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error: error as unknown }),
  );
}

let client: Client;
let calls: Call[];
let handleFetch: FetchHandler;

function at(path: string) {
  return calls.filter(call => call.url === `/api/v1${path}`);
}

function bootstraps() {
  return calls.filter(call => call.url === BOOTSTRAP);
}

function sentNonces(path: string) {
  return at(path).map(call => call.options.headers.get("X-Studio-Nonce"));
}

async function reached(path: string, count: number) {
  await vi.waitFor(() => expect(at(path)).toHaveLength(count), {
    interval: 1,
    timeout: 1000,
  });
}

async function seedNonce() {
  handleFetch = call => call.url === BOOTSTRAP
    ? ok({ nonce: OLD_NONCE })
    : ok();
  await client.request("/seed", { method: "POST" });
  expect(bootstraps()).toHaveLength(1);
}

beforeEach(async () => {
  // nonce and bootstrap are module-scoped: every test needs a fresh module,
  // including API wrappers that close over request(). No static client import.
  vi.resetModules();
  calls = [];
  handleFetch = call => { throw new Error(`Unexpected fetch: ${call.url}`); };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options: RequestInit = {}) => {
    const call: Call = {
      url: String(input),
      // Snapshot headers at dispatch: later mutation must not hide a bad nonce.
      options: { ...options, headers: new Headers(options.headers) },
    };
    calls.push(call);
    return handleFetch(call);
  }));
  client = await import("../src/api/client");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("R36 session recovery: successful requests and retry eligibility", () => {
  it("bootstraps once, unwraps successful writes, and reuses the cached nonce", async () => {
    handleFetch = call => call.url === BOOTSTRAP
      ? ok({ nonce: OLD_NONCE })
      : ok({ id: call.url }, 201);

    await expect(client.request("/first", { method: "POST", body: "{}" }))
      .resolves.toEqual({ id: "/api/v1/first" });
    await expect(client.request("/second", { method: "PATCH", body: "{}" }))
      .resolves.toEqual({ id: "/api/v1/second" });

    expect(calls).toHaveLength(3);
    expect(bootstraps()).toHaveLength(1);
    expect(sentNonces("/first")).toEqual([OLD_NONCE]);
    expect(sentNonces("/second")).toEqual([OLD_NONCE]);
    expect(bootstraps()[0]!.options.headers.has("X-Studio-Nonce")).toBe(false);
  });

  it.each([undefined, "GET", "get", "HEAD", "head"])(
    "%s reads neither bootstrap nor recover from NONCE_REQUIRED", async method => {
      handleFetch = () => failure();
      await expect(client.request("/read", { method }))
        .rejects.toMatchObject({ status: 403, code: "NONCE_REQUIRED" });
      expect(calls).toHaveLength(1);
      expect(bootstraps()).toHaveLength(0);
      expect(at("/read")[0]!.options.headers.has("X-Studio-Nonce")).toBe(false);
    },
  );

  it("successful GET unwraps data without bootstrapping", async () => {
    handleFetch = () => ok({ items: [] });
    await expect(client.request("/projects")).resolves.toEqual({ items: [] });
    expect(calls).toHaveLength(1);
    expect(bootstraps()).toHaveLength(0);
  });

  it.each(["GET", "HEAD"])("a %s rejection cannot clear a cached write nonce", async method => {
    await seedNonce();
    handleFetch = call => call.url.endsWith("/read") ? failure() : ok();
    await expect(client.request("/read", { method }))
      .rejects.toMatchObject({ code: "NONCE_REQUIRED" });
    await client.request("/probe", { method: "POST" });
    expect(bootstraps()).toHaveLength(1);
    expect(sentNonces("/probe")).toEqual([OLD_NONCE]);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "post"])(
    "%s refreshes only after nonce rejection and retries exactly once", async method => {
      handleFetch = call => {
        if (call.url === BOOTSTRAP)
          return ok({ nonce: bootstraps().length === 1 ? OLD_NONCE : NEW_NONCE });
        return at("/write").length === 1 ? failure() : ok({ saved: true });
      };
      await expect(client.request("/write", { method, body: "{}" }))
        .resolves.toEqual({ saved: true });
      expect(bootstraps()).toHaveLength(2);
      expect(sentNonces("/write")).toEqual([OLD_NONCE, NEW_NONCE]);
      expect(at("/write").map(call => call.options.method)).toEqual([method, method]);
    },
  );

  it.each([
    [403, "ORIGIN_REJECTED"],
    [403, "HOST_REJECTED"],
    [403, "INTERNAL_BROWSER_FORBIDDEN"],
    [403, "FORBIDDEN"],
    [403, "nonce_required"],
    [403, "NONCE_REQUIRED "],
    [401, "NONCE_REQUIRED"],
    [409, "VERSION_CONFLICT"],
    [500, "NONCE_REQUIRED"],
    [503, "SERVICE_UNAVAILABLE"],
  ] as const)("does not replay or clear the nonce for %i/%s, even when retryable", async (status, code) => {
    await seedNonce();
    handleFetch = call => call.url.endsWith("/write")
      ? failure(status, code, "original-error")
      : ok();
    await expect(client.request("/write", { method: "POST", body: "{}" }))
      .rejects.toMatchObject({ status, code, requestId: "original-error", retryable: true });
    await client.request("/probe", { method: "POST" });
    expect(at("/write")).toHaveLength(1);
    expect(bootstraps()).toHaveLength(1);
    expect(sentNonces("/probe")).toEqual([OLD_NONCE]);
  });

  it.each(["", "not-json", JSON.stringify({ code: "NONCE_REQUIRED" }), JSON.stringify({ error: {} })])(
    "does not infer a nonce rejection from a malformed 403 body: %s", async responseBody => {
      await seedNonce();
      handleFetch = call => call.url.endsWith("/write")
        ? new Response(responseBody, { status: 403 })
        : ok();
      await expect(client.request("/write", { method: "POST" }))
        .rejects.toMatchObject({ status: 403, code: "INVALID_RESPONSE" });
      await client.request("/probe", { method: "POST" });
      expect(at("/write")).toHaveLength(1);
      expect(bootstraps()).toHaveLength(1);
      expect(sentNonces("/probe")).toEqual([OLD_NONCE]);
    },
  );

  it("does not replay a lost write response or discard the cached nonce", async () => {
    await seedNonce();
    handleFetch = call => {
      if (call.url.endsWith("/write")) throw new TypeError("Connection reset after commit");
      return ok();
    };
    await expect(client.request("/write", { method: "POST" }))
      .rejects.toMatchObject({ status: 0, code: "OFFLINE" });
    await client.request("/probe", { method: "POST" });
    expect(at("/write")).toHaveLength(1);
    expect(bootstraps()).toHaveLength(1);
    expect(sentNonces("/probe")).toEqual([OLD_NONCE]);
  });

  it("returns the second nonce error without a third bootstrap or write", async () => {
    handleFetch = call => {
      if (call.url === BOOTSTRAP)
        return ok({ nonce: bootstraps().length === 1 ? OLD_NONCE : NEW_NONCE });
      if (at("/write").length > 2) throw new Error("Unexpected third write");
      return failure(403, "NONCE_REQUIRED", `rejection-${at("/write").length}`);
    };
    await expect(client.request("/write", { method: "POST" }))
      .rejects.toMatchObject({ status: 403, code: "NONCE_REQUIRED", requestId: "rejection-2" });
    expect(sentNonces("/write")).toEqual([OLD_NONCE, NEW_NONCE]);
    expect(bootstraps()).toHaveLength(2);
  });

  it.each(["transport", "forbidden"])("never sends a third write after a retry %s failure", async mode => {
    handleFetch = call => {
      if (call.url === BOOTSTRAP)
        return ok({ nonce: bootstraps().length === 1 ? OLD_NONCE : NEW_NONCE });
      if (at("/write").length === 1) return failure();
      if (mode === "transport") throw new TypeError("Response lost on retry");
      return failure(403, "ORIGIN_REJECTED");
    };
    await expect(client.request("/write", { method: "POST" })).rejects.toMatchObject({
      code: mode === "transport" ? "OFFLINE" : "ORIGIN_REJECTED",
    });
    expect(at("/write")).toHaveLength(2);
    expect(bootstraps()).toHaveLength(2);
  });
});

describe("R36 session recovery: bootstrap failures", () => {
  it.each([
    [403, "NONCE_REQUIRED"],
    [403, "HOST_REJECTED"],
    [500, "DATABASE_ERROR"],
  ] as const)("bootstrap %i/%s sends no write and permits a later fresh bootstrap", async (status, code) => {
    handleFetch = () => failure(status, code, "bootstrap-error");
    await expect(client.request("/write", { method: "POST" }))
      .rejects.toMatchObject({ status, code, requestId: "bootstrap-error" });
    expect(calls).toHaveLength(1);
    expect(at("/write")).toHaveLength(0);

    handleFetch = call => call.url === BOOTSTRAP ? ok({ nonce: NEW_NONCE }) : ok();
    await expect(client.request("/later", { method: "POST" })).resolves.toEqual({ saved: true });
    expect(bootstraps()).toHaveLength(2);
    expect(sentNonces("/later")).toEqual([NEW_NONCE]);
  });

  it.each([null, {}, { nonce: null }, { nonce: 123 }, { nonce: false }, { nonce: "" }, { nonce: " \t\n" }])(
    "rejects invalid bootstrap data %j before sending any write", async data => {
      handleFetch = () => ok(data);
      await expect(client.request("/write", { method: "POST" }))
        .rejects.toMatchObject({ status: 200, code: "INVALID_RESPONSE" });
      expect(calls).toHaveLength(1);
      expect(at("/write")).toHaveLength(0);
      handleFetch = call => call.url === BOOTSTRAP ? ok({ nonce: NEW_NONCE }) : ok();
      await client.request("/later", { method: "POST" });
      expect(bootstraps()).toHaveLength(2);
      expect(sentNonces("/later")).toEqual([NEW_NONCE]);
    },
  );

  it("shares a failing initial bootstrap, sends no writes, and releases singleflight for later callers", async () => {
    const initial = deferred<Response>();
    handleFetch = () => initial.promise;
    const first = outcome(client.request("/first", { method: "POST" }));
    const second = outcome(client.request("/second", { method: "POST" }));
    await reached("/system/bootstrap", 1);
    initial.reject(new TypeError("Backend is restarting"));
    for (const result of await Promise.all([first, second]))
      expect(result).toMatchObject({ ok: false, error: { status: 0, code: "OFFLINE" } });
    expect(calls).toHaveLength(1);

    handleFetch = call => call.url === BOOTSTRAP ? ok({ nonce: NEW_NONCE }) : ok();
    await client.request("/later", { method: "POST" });
    expect(bootstraps()).toHaveLength(2);
    expect(sentNonces("/later")).toEqual([NEW_NONCE]);
  });

  it.each(["transport", "forbidden", "invalid-nonce"])(
    "a refresh bootstrap %s failure does not resend the rejected write", async mode => {
      await seedNonce();
      handleFetch = call => {
        if (call.url !== BOOTSTRAP) return failure();
        if (mode === "transport") throw new TypeError("Bootstrap disconnected");
        return mode === "forbidden" ? failure(403, "NONCE_REQUIRED") : ok({ nonce: "" });
      };
      await expect(client.request("/write", { method: "POST" })).rejects.toMatchObject({
        code: mode === "transport" ? "OFFLINE" : mode === "forbidden" ? "NONCE_REQUIRED" : "INVALID_RESPONSE",
      });
      expect(at("/write")).toHaveLength(1);
      expect(bootstraps()).toHaveLength(2);
    },
  );
});

describe("R36 session recovery: replay preserves the original request", () => {
  it.each(["JSON", "FormData"])("preserves %s body, version, idempotency key, and signal", async kind => {
    const form = new FormData();
    form.append("files", new Blob(["photo-bytes"], { type: "image/png" }), "原图.png");
    form.append("groupName", "原分组");
    form.append("tag", "one");
    form.append("tag", "two");
    const body = kind === "JSON" ? '{ "name": "数码蛋挞", "version": 7 }\n' : form;
    const originalHeaders = new Headers({
      "If-Match": '"7"',
      "Idempotency-Key": "same-operation-key",
      "X-Custom-Header": "preserve-me",
    });
    const controller = new AbortController();
    const options: RequestInit = {
      method: "POST", body, headers: originalHeaders, signal: controller.signal,
      credentials: "same-origin", cache: "no-store",
    };
    handleFetch = call => call.url === BOOTSTRAP
      ? ok({ nonce: bootstraps().length === 1 ? OLD_NONCE : NEW_NONCE })
      : at("/write").length === 1 ? failure() : ok();

    await client.request("/write", options);
    expect(sentNonces("/write")).toEqual([OLD_NONCE, NEW_NONCE]);
    for (const call of at("/write")) {
      expect(call.options.body).toBe(body);
      expect(call.options.headers.get("If-Match")).toBe('"7"');
      expect(call.options.headers.get("Idempotency-Key")).toBe("same-operation-key");
      expect(call.options.headers.get("X-Custom-Header")).toBe("preserve-me");
      expect(call.options.headers.get("Content-Type")).toBe(kind === "JSON" ? "application/json" : null);
      expect(call.options.signal).toBe(controller.signal);
      expect(call.options.credentials).toBe("same-origin");
      expect(call.options.cache).toBe("no-store");
    }
    expect(options.body).toBe(body);
    expect(options.headers).toBe(originalHeaders);
    expect(originalHeaders.has("X-Studio-Nonce")).toBe(false);
    expect(originalHeaders.has("Content-Type")).toBe(false);
    expect(form.getAll("tag")).toEqual(["one", "two"]);
    expect(form.get("groupName")).toBe("原分组");
    expect(await (form.get("files") as Blob).text()).toBe("photo-bytes");
  });

  it("preserves an explicit Content-Type across recovery", async () => {
    handleFetch = call => call.url === BOOTSTRAP
      ? ok({ nonce: bootstraps().length === 1 ? OLD_NONCE : NEW_NONCE })
      : at("/write").length === 1 ? failure() : ok();
    await client.request("/write", {
      method: "PATCH", body: '{"name":"new"}',
      headers: { "Content-Type": "application/merge-patch+json", "If-Match": '"9"' },
    });
    expect(at("/write").map(call => call.options.headers.get("Content-Type")))
      .toEqual(["application/merge-patch+json", "application/merge-patch+json"]);
    expect(sentNonces("/write")).toEqual([OLD_NONCE, NEW_NONCE]);
  });

  it.each([false, true])("never replays a ReadableStream (consumed on first attempt: %s)", async consumed => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("one-shot-body"));
        controller.close();
      },
    });
    handleFetch = async call => {
      if (call.url === BOOTSTRAP) return ok({ nonce: OLD_NONCE });
      if (consumed) expect(await new Response(call.options.body).text()).toBe("one-shot-body");
      return failure();
    };
    await expect(client.request("/stream", { method: "POST", body: stream }))
      .rejects.toMatchObject({ status: 403, code: "NONCE_REQUIRED" });
    expect(at("/stream")).toHaveLength(1);
    expect(at("/stream")[0]!.options.body).toBe(stream);
    expect(bootstraps()).toHaveLength(1);
  });
});

describe("R36 session recovery: singleflight and late nonce responses", () => {
  it("coalesces initial bootstrap for concurrent writes", async () => {
    const initial = deferred<Response>();
    handleFetch = call => call.url === BOOTSTRAP ? initial.promise : ok();
    const pending = ["/first", "/second", "/third"].map(path =>
      outcome(client.request(path, { method: "POST" })));
    await reached("/system/bootstrap", 1);
    expect(calls).toHaveLength(1);
    initial.resolve(ok({ nonce: OLD_NONCE }));
    for (const result of await Promise.all(pending)) expect(result.ok).toBe(true);
    expect(bootstraps()).toHaveLength(1);
    for (const path of ["/first", "/second", "/third"])
      expect(sentNonces(path)).toEqual([OLD_NONCE]);
  });

  it("coalesces concurrent nonce refreshes, including a new write arriving during refresh", async () => {
    await seedNonce();
    const firstRejection = deferred<Response>();
    const secondRejection = deferred<Response>();
    const refresh = deferred<Response>();
    handleFetch = call => {
      if (call.url === BOOTSTRAP) return refresh.promise;
      if (call.options.headers.get("X-Studio-Nonce") === NEW_NONCE) return ok();
      return call.url.endsWith("/first") ? firstRejection.promise : secondRejection.promise;
    };
    const first = outcome(client.request("/first", { method: "POST" }));
    const second = outcome(client.request("/second", { method: "POST" }));
    await reached("/first", 1);
    await reached("/second", 1);
    firstRejection.resolve(failure());
    secondRejection.resolve(failure());
    await reached("/system/bootstrap", 2);
    const third = outcome(client.request("/third", { method: "POST" }));
    expect(at("/third")).toHaveLength(0);
    refresh.resolve(ok({ nonce: NEW_NONCE }));
    for (const result of await Promise.all([first, second, third])) expect(result.ok).toBe(true);
    expect(bootstraps()).toHaveLength(2);
    expect(sentNonces("/first")).toEqual([OLD_NONCE, NEW_NONCE]);
    expect(sentNonces("/second")).toEqual([OLD_NONCE, NEW_NONCE]);
    expect(sentNonces("/third")).toEqual([NEW_NONCE]);
  });

  it("shares a failed refresh without replaying either write and allows later recovery", async () => {
    await seedNonce();
    const refresh = deferred<Response>();
    handleFetch = call => call.url === BOOTSTRAP ? refresh.promise : failure();
    const pending = ["/first", "/second"].map(path => outcome(client.request(path, { method: "POST" })));
    await reached("/system/bootstrap", 2);
    refresh.reject(new TypeError("Refresh unavailable"));
    for (const result of await Promise.all(pending))
      expect(result).toMatchObject({ ok: false, error: { code: "OFFLINE" } });
    expect(bootstraps()).toHaveLength(2);
    expect(at("/first")).toHaveLength(1);
    expect(at("/second")).toHaveLength(1);
    handleFetch = call => call.url === BOOTSTRAP ? ok({ nonce: NEW_NONCE }) : ok();
    await client.request("/later", { method: "POST" });
    expect(bootstraps()).toHaveLength(3);
    expect(sentNonces("/later")).toEqual([NEW_NONCE]);
  });

  it.each(["NONCE_REQUIRED", "ORIGIN_REJECTED"])(
    "a late old-nonce %s response cannot invalidate a completed refresh", async code => {
      await seedNonce();
      const lateResponse = deferred<Response>();
      handleFetch = call => {
        if (call.url === BOOTSTRAP) return ok({ nonce: NEW_NONCE });
        if (call.options.headers.get("X-Studio-Nonce") === NEW_NONCE) return ok();
        return call.url.endsWith("/late") ? lateResponse.promise : failure();
      };
      const late = outcome(client.request("/late", { method: "POST" }));
      await reached("/late", 1);
      await client.request("/fast", { method: "POST" });
      expect(sentNonces("/fast")).toEqual([OLD_NONCE, NEW_NONCE]);
      lateResponse.resolve(failure(403, code));
      const result = await late;
      if (code === "NONCE_REQUIRED") {
        expect(result.ok).toBe(true);
        expect(sentNonces("/late")).toEqual([OLD_NONCE, NEW_NONCE]);
      } else {
        expect(result).toMatchObject({ ok: false, error: { code } });
        expect(sentNonces("/late")).toEqual([OLD_NONCE]);
      }
      await client.request("/probe", { method: "POST" });
      expect(bootstraps()).toHaveLength(2);
      expect(sentNonces("/probe")).toEqual([NEW_NONCE]);
    },
  );

  it("a late second rejection stays bounded and cannot clear an even newer nonce", async () => {
    await seedNonce();
    const newestNonce = "session-after-second-restart";
    const lateRetry = deferred<Response>();
    handleFetch = call => {
      if (call.url === BOOTSTRAP)
        return ok({ nonce: bootstraps().length === 2 ? NEW_NONCE : newestNonce });
      const sent = call.options.headers.get("X-Studio-Nonce");
      if (sent === newestNonce) return ok();
      if (call.url.endsWith("/late") && sent === NEW_NONCE) return lateRetry.promise;
      return failure();
    };
    const late = outcome(client.request("/late", { method: "POST" }));
    await reached("/late", 2);
    await client.request("/fast", { method: "POST" });
    expect(sentNonces("/fast")).toEqual([NEW_NONCE, newestNonce]);
    lateRetry.resolve(failure(403, "NONCE_REQUIRED", "late-second-rejection"));
    await expect(late).resolves.toMatchObject({
      ok: false, error: { code: "NONCE_REQUIRED", requestId: "late-second-rejection" },
    });
    await client.request("/probe", { method: "POST" });
    expect(sentNonces("/late")).toEqual([OLD_NONCE, NEW_NONCE]);
    expect(sentNonces("/probe")).toEqual([newestNonce]);
    expect(bootstraps()).toHaveLength(3);
  });
});

describe("R36 session recovery: caller cancellation", () => {
  it.each([undefined, new Error("Caller stopped"), "custom-abort-reason"])(
    "a pre-aborted caller sends no bootstrap or write (%s)", async reason => {
      const controller = new AbortController();
      controller.abort(reason);
      await expect(client.request("/write", { method: "POST", signal: controller.signal }))
        .rejects.toBe(controller.signal.reason);
      expect(calls).toHaveLength(0);
    },
  );

  it("checks cancellation again after awaiting an already cached nonce", async () => {
    await seedNonce();
    const controller = new AbortController();
    const pending = outcome(client.request("/write", { method: "POST", signal: controller.signal }));
    controller.abort();
    await expect(pending).resolves.toMatchObject({ ok: false, error: controller.signal.reason });
    expect(at("/write")).toHaveLength(0);
    expect(bootstraps()).toHaveLength(1);
  });

  it("cancels one initial-bootstrap waiter promptly while other callers continue sharing it", async () => {
    const initial = deferred<Response>();
    handleFetch = call => call.url === BOOTSTRAP ? initial.promise : ok();
    const controller = new AbortController();
    let cancelledResult: Awaited<ReturnType<typeof outcome>> | undefined;
    const cancelled = outcome(client.request("/cancelled", { method: "POST", signal: controller.signal }))
      .then(result => { cancelledResult = result; return result; });
    const survivor = outcome(client.request("/survivor", { method: "POST" }));
    await reached("/system/bootstrap", 1);
    controller.abort(new Error("Only this caller stopped"));
    // The bootstrap is deliberately still unresolved at this assertion.
    await vi.waitFor(() => expect(cancelledResult).toMatchObject({ ok: false, error: controller.signal.reason }), {
      interval: 1, timeout: 1000,
    });
    const newcomer = outcome(client.request("/newcomer", { method: "POST" }));
    expect(bootstraps()).toHaveLength(1);
    expect(bootstraps()[0]!.options.signal?.aborted ?? false).toBe(false);
    initial.resolve(ok({ nonce: NEW_NONCE }));
    await cancelled;
    for (const result of await Promise.all([survivor, newcomer])) expect(result.ok).toBe(true);
    expect(at("/cancelled")).toHaveLength(0);
    expect(sentNonces("/survivor")).toEqual([NEW_NONCE]);
    expect(sentNonces("/newcomer")).toEqual([NEW_NONCE]);
    expect(bootstraps()).toHaveLength(1);
  });

  it("cancels one refresh waiter promptly without cancelling another caller's retry", async () => {
    await seedNonce();
    const refresh = deferred<Response>();
    handleFetch = call => {
      if (call.url === BOOTSTRAP) return refresh.promise;
      return call.options.headers.get("X-Studio-Nonce") === OLD_NONCE ? failure() : ok();
    };
    const controller = new AbortController();
    let cancelledResult: Awaited<ReturnType<typeof outcome>> | undefined;
    const cancelled = outcome(client.request("/cancelled", { method: "POST", signal: controller.signal }))
      .then(result => { cancelledResult = result; return result; });
    const survivor = outcome(client.request("/survivor", { method: "POST" }));
    await reached("/system/bootstrap", 2);
    controller.abort();
    await vi.waitFor(() => expect(cancelledResult).toMatchObject({ ok: false, error: controller.signal.reason }), {
      interval: 1, timeout: 1000,
    });
    expect(bootstraps()[1]!.options.signal?.aborted ?? false).toBe(false);
    refresh.resolve(ok({ nonce: NEW_NONCE }));
    await cancelled;
    await expect(survivor).resolves.toMatchObject({ ok: true });
    expect(sentNonces("/cancelled")).toEqual([OLD_NONCE]);
    expect(sentNonces("/survivor")).toEqual([OLD_NONCE, NEW_NONCE]);
    expect(bootstraps()).toHaveLength(2);
  });

  it("does not refresh or retry when cancellation precedes delivery of the first 403", async () => {
    await seedNonce();
    const response = deferred<Response>();
    handleFetch = () => response.promise;
    const controller = new AbortController();
    const pending = outcome(client.request("/write", { method: "POST", signal: controller.signal }));
    await reached("/write", 1);
    controller.abort();
    response.resolve(failure());
    await expect(pending).resolves.toMatchObject({ ok: false, error: controller.signal.reason });
    expect(at("/write")).toHaveLength(1);
    expect(bootstraps()).toHaveLength(1);
  });

  it("checks cancellation after decoding a nonce rejection and sends no retry", async () => {
    await seedNonce();
    const decoding = deferred<unknown>();
    const started = deferred<void>();
    const response = failure();
    vi.spyOn(response, "json").mockImplementation(() => {
      started.resolve();
      return decoding.promise;
    });
    handleFetch = () => response;
    const controller = new AbortController();
    const pending = outcome(client.request("/write", { method: "POST", signal: controller.signal }));
    await started.promise;
    controller.abort();
    decoding.resolve({ error: { code: "NONCE_REQUIRED" } });
    await expect(pending).resolves.toMatchObject({ ok: false, error: controller.signal.reason });
    expect(at("/write")).toHaveLength(1);
    expect(bootstraps()).toHaveLength(1);
  });

  it("preserves a transport AbortError without refreshing or replaying", async () => {
    await seedNonce();
    const error = new DOMException("Request aborted", "AbortError");
    handleFetch = () => { throw error; };
    await expect(client.request("/write", { method: "POST" })).rejects.toBe(error);
    expect(at("/write")).toHaveLength(1);
    expect(bootstraps()).toHaveLength(1);
  });
});
