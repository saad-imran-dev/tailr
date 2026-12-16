import { describe, expect, it } from "vitest"

import { guardRequest } from "../guard-request"
import { allowedHostNames, decideRequest } from "../request-guard"

type Facts = Parameters<typeof decideRequest>[0]
const base: Facts = {
  method: "GET",
  host: "localhost:3000",
  origin: null,
  secFetchSite: null,
}
const ok = { ok: true }
const host = { ok: false, error: "forbidden_host" }
const origin = { ok: false, error: "forbidden_origin" }

// [name, facts, expected]
const cases: [string, Partial<Facts>, unknown][] = [
  // Hosts
  ["localhost with a port", { host: "localhost:3000" }, ok],
  ["localhost without a port", { host: "localhost" }, ok],
  ["127.0.0.1 with a port", { host: "127.0.0.1:3000" }, ok],
  ["127.0.0.1 without a port", { host: "127.0.0.1" }, ok],
  ["[::1] with a port", { host: "[::1]:3000" }, ok],
  ["[::1] without a port", { host: "[::1]" }, ok],
  ["uppercase LOCALHOST", { host: "LOCALHOST:3000" }, ok],
  ["host with spaces around", { host: " localhost:3000 " }, host],
  [
    "a duplicated Host joined by a comma, localhost first",
    { host: "localhost:3000, evil.example" },
    host,
  ],
  [
    "a duplicated Host joined by a comma, evil first",
    { host: "evil.example, localhost" },
    host,
  ],
  ["two local hosts joined", { host: "localhost,127.0.0.1" }, host],
  ["a tab inside", { host: "localhost\t:3000" }, host],
  ["a rebinding name", { host: "evil.example" }, host],
  ["a rebinding name with the port", { host: "evil.example:3000" }, host],
  ["127.0.0.1.evil.com", { host: "127.0.0.1.evil.com" }, host],
  ["localhost.evil.com", { host: "localhost.evil.com:3000" }, host],
  ["evil.com-localhost", { host: "evil-localhost" }, host],
  ["a subdomain of localhost", { host: "a.localhost:3000" }, host],
  ["credentials in the host", { host: "localhost@evil.example" }, host],
  ["credentials before a local name", { host: "evil.example@localhost" }, host],
  ["a path in the host", { host: "localhost/evil" }, host],
  ["trailing dot", { host: "localhost.:3000" }, host],
  ["trailing dot on the ip", { host: "127.0.0.1.:3000" }, host],
  ["no Host header", { host: null }, host],
  ["empty Host", { host: "" }, host],
  ["port that is not a number", { host: "localhost:abc" }, host],
  ["port too long", { host: "localhost:1234567" }, host],
  ["the long IPv6 form of loopback", { host: "[0:0:0:0:0:0:0:1]:3000" }, host],
  ["another loopback address", { host: "127.0.0.2:3000" }, host],
  ["0.0.0.0", { host: "0.0.0.0:3000" }, host],
  ["an IPv6 without brackets", { host: "::1" }, host],
  ["a numeric IP of a LAN", { host: "192.168.1.5:3000" }, host],
  [
    "a host that is not on the list is refused on a POST too",
    { method: "POST", host: "evil.example" },
    host,
  ],
  // Reads need only the host
  [
    "GET with a foreign Origin (a read; the browser blocks the answer)",
    { origin: "https://evil.example" },
    ok,
  ],
  ["HEAD", { method: "HEAD" }, ok],
  ["OPTIONS", { method: "OPTIONS", origin: "https://evil.example" }, ok],
  ["GET cross-site", { secFetchSite: "cross-site" }, ok],
  // Writes
  ["POST with neither header (curl, scripts, the e2e)", { method: "POST" }, ok],
  ["PUT with neither header", { method: "PUT" }, ok],
  [
    "POST same origin",
    {
      method: "POST",
      origin: "http://localhost:3000",
      secFetchSite: "same-origin",
    },
    ok,
  ],
  [
    "POST with Sec-Fetch-Site none (typed or bookmarked)",
    { method: "POST", secFetchSite: "none" },
    ok,
  ],
  [
    "DELETE same origin",
    { method: "DELETE", origin: "http://localhost:3000" },
    ok,
  ],
  [
    "PATCH same origin on 127.0.0.1",
    {
      method: "PATCH",
      host: "127.0.0.1:3000",
      origin: "http://127.0.0.1:3000",
    },
    ok,
  ],
  [
    "POST from a foreign Origin",
    { method: "POST", origin: "https://evil.example" },
    origin,
  ],
  [
    "PUT from a foreign Origin",
    { method: "PUT", origin: "https://evil.example" },
    origin,
  ],
  [
    "DELETE from a foreign Origin",
    { method: "DELETE", origin: "https://evil.example" },
    origin,
  ],
  [
    "PATCH from a foreign Origin",
    { method: "PATCH", origin: "https://evil.example" },
    origin,
  ],
  [
    "Origin null (a sandboxed iframe)",
    { method: "POST", origin: "null" },
    origin,
  ],
  ["Origin that is not a URL", { method: "POST", origin: "garbage" }, origin],
  [
    "Origin on another local port (same-site, not same origin)",
    { method: "POST", origin: "http://localhost:4000" },
    origin,
  ],
  [
    "Origin localhost where the Host is 127.0.0.1",
    { method: "POST", host: "127.0.0.1:3000", origin: "http://localhost:3000" },
    origin,
  ],
  [
    "Origin with another scheme",
    { method: "POST", origin: "file://localhost:3000" },
    origin,
  ],
  [
    "Origin that only starts with the host",
    { method: "POST", origin: "http://localhost:3000.evil.com" },
    origin,
  ],
  [
    "Sec-Fetch-Site cross-site",
    { method: "POST", secFetchSite: "cross-site" },
    origin,
  ],
  [
    "Sec-Fetch-Site same-site (another localhost port)",
    { method: "POST", secFetchSite: "same-site" },
    origin,
  ],
  [
    "Sec-Fetch-Site with an unknown value",
    { method: "POST", secFetchSite: "whatever" },
    origin,
  ],
  [
    "a good Origin but Sec-Fetch-Site cross-site",
    {
      method: "POST",
      origin: "http://localhost:3000",
      secFetchSite: "cross-site",
    },
    origin,
  ],
  [
    "a foreign Origin but Sec-Fetch-Site same-origin (a lie): the Origin still decides",
    {
      method: "POST",
      origin: "https://evil.example",
      secFetchSite: "same-origin",
    },
    origin,
  ],
  [
    "lowercase method names",
    { method: "post", origin: "https://evil.example" },
    origin,
  ],
  // Rebinding on a write
  [
    "a rebinding host with its own origin",
    {
      method: "POST",
      host: "evil.example:3000",
      origin: "http://evil.example:3000",
    },
    host,
  ],
]

describe("decideRequest", () => {
  it.each(cases)("%s", (_name, over, expected) => {
    expect(decideRequest({ ...base, ...over })).toEqual(expected)
  })

  it("has a table of at least 40 cases", () => {
    expect(cases.length).toBeGreaterThanOrEqual(40)
  })

  it("TAILR_ALLOWED_HOSTS adds names (without the ports), and nothing else", () => {
    const extra = " Tailr.test , my-box.lan:8080,,bad host,evil.example@x "
    expect(allowedHostNames(extra)).toEqual(
      new Set(["localhost", "127.0.0.1", "[::1]", "tailr.test", "my-box.lan"]),
    )
    expect(
      decideRequest({ ...base, host: "tailr.test:3000", extraHosts: extra }),
    ).toEqual(ok)
    expect(
      decideRequest({ ...base, host: "my-box.lan", extraHosts: extra }),
    ).toEqual(ok)
    expect(
      decideRequest({ ...base, host: "evil.example", extraHosts: extra }),
    ).toEqual(host)
    // A write from that name needs its own origin.
    expect(
      decideRequest({
        ...base,
        method: "POST",
        host: "tailr.test:3000",
        origin: "http://tailr.test:3000",
        extraHosts: extra,
      }),
    ).toEqual(ok)
    expect(
      decideRequest({
        ...base,
        method: "POST",
        host: "tailr.test:3000",
        origin: "https://evil.example",
        extraHosts: extra,
      }),
    ).toEqual(origin)
  })

  it("an empty or missing TAILR_ALLOWED_HOSTS adds nothing", () => {
    expect(allowedHostNames("")).toEqual(
      new Set(["localhost", "127.0.0.1", "[::1]"]),
    )
    expect(allowedHostNames(undefined)).toEqual(
      new Set(["localhost", "127.0.0.1", "[::1]"]),
    )
  })
})

describe("guardRequest has no fallback to the URL's host", () => {
  const fake = (
    headers: Record<string, string>,
    url = "http://localhost:3000/api/x",
  ) =>
    ({
      method: "GET",
      url,
      headers: new Headers(headers),
    }) as unknown as Request

  it("a request with no Host header is refused, though its URL says localhost", () => {
    expect(guardRequest(fake({}))?.status).toBe(403)
  })
  it("an empty Host is refused", () => {
    expect(guardRequest(fake({ host: "" }))?.status).toBe(403)
  })
  it("a duplicated Host (the Headers API joins them with a comma) is refused", () => {
    expect(
      guardRequest(fake({ host: "localhost:3000, evil.example" }))?.status,
    ).toBe(403)
    expect(
      guardRequest(fake({ host: "evil.example, localhost:3000" }))?.status,
    ).toBe(403)
  })
  it("a plain local Host passes, and the answer to a refusal is the fixed JSON", async () => {
    expect(guardRequest(fake({ host: "localhost:3000" }))).toBeNull()
    const res = guardRequest(fake({ host: "evil.example" })) as Response
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: "forbidden_host" })
  })
  it("the test helper gives a Request built in a test the host of its URL", () => {
    expect(new Request("http://localhost:3000/x").headers.get("host")).toBe(
      "localhost:3000",
    )
    expect(
      new Request("http://localhost/x", {
        headers: { host: "evil.example" },
      }).headers.get("host"),
    ).toBe("evil.example")
  })
})
