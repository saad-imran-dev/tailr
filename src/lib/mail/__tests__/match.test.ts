import { describe, expect, it } from "vitest"
import { matchApplication } from "../match"

const MAILBOX = "saad@x.com"
const apps = [
  { id: "aaaa1111aaaa1111", company: "Acme" },
  { id: "bbbb2222bbbb2222", company: "Globex Labs" },
  { id: "cccc3333cccc3333", company: "Initech" },
]
const m = (over: Record<string, unknown> = {}) => ({
  from: "recruiter@someone.com",
  subject: "Hello",
  addrs: [] as string[],
  ...over,
})

describe("matchApplication by alias", () => {
  it("finds the application by the alias in the to or cc addresses", () => {
    expect(
      matchApplication(
        m({ addrs: ["saad+bbbb2222bbbb2222@x.com"] }),
        apps,
        MAILBOX,
      ),
    ).toEqual({
      applicationId: "bbbb2222bbbb2222",
      how: "alias",
    })
  })

  it("prefers the alias over a company hit", () => {
    const out = matchApplication(
      m({
        subject: "Acme: next steps",
        addrs: ["saad+cccc3333cccc3333@x.com"],
      }),
      apps,
      MAILBOX,
    )
    expect(out).toEqual({ applicationId: "cccc3333cccc3333", how: "alias" })
  })

  it("ignores an alias whose id is not one of the applications, and falls back", () => {
    expect(
      matchApplication(
        m({ addrs: ["saad+zzzz9999zzzz9999@x.com"] }),
        apps,
        MAILBOX,
      ),
    ).toEqual({
      applicationId: null,
      how: "none",
    })
    expect(
      matchApplication(
        m({
          subject: "Initech update",
          addrs: ["saad+zzzz9999zzzz9999@x.com"],
        }),
        apps,
        MAILBOX,
      ),
    ).toEqual({ applicationId: "cccc3333cccc3333", how: "company" })
  })

  it("matches a hex id and a different case of the address", () => {
    expect(
      matchApplication(
        m({ addrs: ["SAAD+AAAA1111AAAA1111@X.COM"] }),
        apps,
        MAILBOX,
      ).how,
    ).toBe("alias")
  })
})

describe("matchApplication by company", () => {
  it("matches one company named in the sender or the subject", () => {
    expect(
      matchApplication(m({ from: "jobs@acme.com" }), apps, MAILBOX),
    ).toEqual({
      applicationId: "aaaa1111aaaa1111",
      how: "company",
    })
    expect(
      matchApplication(
        m({ subject: "Your application at Globex Labs" }),
        apps,
        MAILBOX,
      ),
    ).toEqual({
      applicationId: "bbbb2222bbbb2222",
      how: "company",
    })
    expect(
      matchApplication(
        m({ from: "Acme Recruiting <hr@mail.example>" }),
        apps,
        MAILBOX,
      ).how,
    ).toBe("company")
  })

  it("is none when two companies match", () => {
    expect(
      matchApplication(m({ subject: "Acme and Initech" }), apps, MAILBOX),
    ).toEqual({
      applicationId: null,
      how: "none",
    })
  })

  it("is none when two applications are for the same company", () => {
    const twice = [...apps, { id: "dddd4444dddd4444", company: "Acme" }]
    expect(matchApplication(m({ subject: "Acme" }), twice, MAILBOX).how).toBe(
      "none",
    )
  })

  it("is none for a company name under three characters", () => {
    const short = [
      { id: "eeee5555eeee5555", company: "IO" },
      { id: "ffff6666ffff6666", company: "  AB " },
    ]
    expect(
      matchApplication(
        m({ subject: "IO and AB are here", from: "io@ab.com" }),
        short,
        MAILBOX,
      ).how,
    ).toBe("none")
  })

  it("matches whole words only: 'Arm' is not in 'alarm' and 'Acme' is not in 'Acmeville'", () => {
    const arm = [{ id: "aaaa1111aaaa1111", company: "Arm" }]
    expect(
      matchApplication(m({ subject: "Fire alarm test" }), arm, MAILBOX).how,
    ).toBe("none")
    expect(
      matchApplication(m({ subject: "Acmeville news" }), apps, MAILBOX).how,
    ).toBe("none")
    expect(
      matchApplication(m({ subject: "News from Arm, finally" }), arm, MAILBOX)
        .how,
    ).toBe("company")
  })

  it("ignores a company's legal suffix when the sender does not use it", () => {
    const withSuffix = [
      { id: "aaaa1111aaaa1111", company: "Northwind Logistics Srl" },
    ]
    expect(
      matchApplication(
        m({ subject: "Northwind Logistics: your interview" }),
        withSuffix,
        MAILBOX,
      ).how,
    ).toBe("company")
    // The suffix alone is not a company.
    const only = [{ id: "bbbb2222bbbb2222", company: "Srl" }]
    expect(matchApplication(m({ subject: "Srl" }), only, MAILBOX).how).toBe(
      "none",
    )
  })

  it("reads a company name literally: no pattern characters, no hidden characters", () => {
    const odd = [{ id: "aaaa1111aaaa1111", company: "A.B.C. (Holdings)+" }]
    expect(
      matchApplication(
        m({ subject: "A.B.C. (Holdings)+ update" }),
        odd,
        MAILBOX,
      ).how,
    ).toBe("company")
    expect(
      matchApplication(m({ subject: "AxBxCx (Holdings)+" }), odd, MAILBOX).how,
    ).toBe("none")
    expect(
      matchApplication(m({ subject: "Ac​me news" }), apps, MAILBOX).how,
    ).toBe("company")
    expect(
      matchApplication(m({ subject: "ACME news" }), apps, MAILBOX).how,
    ).toBe("company")
  })

  it("is none for no applications, no hit, or junk", () => {
    expect(matchApplication(m(), [], MAILBOX).how).toBe("none")
    expect(
      matchApplication(m({ subject: "Nothing here" }), apps, MAILBOX),
    ).toEqual({
      applicationId: null,
      how: "none",
    })
    expect(
      matchApplication({ from: "", subject: "", addrs: [] }, apps, MAILBOX).how,
    ).toBe("none")
  })

  it("only looks at the start of a very long subject, and stays fast", () => {
    const start = performance.now()
    const out = matchApplication(
      m({ subject: `${"x ".repeat(500_000)} Acme` }),
      apps,
      MAILBOX,
    )
    expect(performance.now() - start).toBeLessThan(2000)
    expect(out.how).toBe("none")
  })
})
