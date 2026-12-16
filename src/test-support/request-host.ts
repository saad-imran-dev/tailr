// Test helper (vitest setup, and the end-to-end script): a Request built in a
// test has no Host header, which a real server always sends. guardRequest
// refuses a missing Host, so a Request made without one gets the host of its own
// URL here, in the test, not in the guard.
const Base = globalThis.Request

class RequestWithHost extends Base {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, init)
    if (!this.headers.has("host")) {
      try {
        this.headers.set("host", new URL(this.url).host)
      } catch {}
    }
  }
}

globalThis.Request = RequestWithHost as typeof Request
