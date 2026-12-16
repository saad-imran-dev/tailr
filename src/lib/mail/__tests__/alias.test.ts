import { describe, expect, it } from "vitest"
import { applicationIdFromAddresses } from "../alias"

const MAILBOX = "saad@x.com"

describe("applicationIdFromAddresses", () => {
  it("takes the id after the plus, for the dedicated mailbox", () => {
    expect(applicationIdFromAddresses(["saad+abc@x.com"], MAILBOX)).toBe("abc")
  })

  it("accepts the ids Tailr makes (16 hex characters) and cuids", () => {
    expect(
      applicationIdFromAddresses(["saad+be51c1fdaf0ed9ed@x.com"], MAILBOX),
    ).toBe("be51c1fdaf0ed9ed")
    expect(
      applicationIdFromAddresses(
        ["saad+cm4x8k2a30000abcd1234efgh@x.com"],
        MAILBOX,
      ),
    ).toBe("cm4x8k2a30000abcd1234efgh")
  })

  it("ignores case in the mailbox and the address, and gives the id in lower case", () => {
    expect(
      applicationIdFromAddresses(["SAAD+AbC123@X.COM"], "Saad@x.com"),
    ).toBe("abc123")
  })

  it("is null for another domain, another name or no plus", () => {
    expect(applicationIdFromAddresses(["saad+abc@y.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["other+abc@x.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["saad@x.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["saadx+abc@x.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["xsaad+abc@x.com"], MAILBOX)).toBeNull()
    expect(
      applicationIdFromAddresses(["saad+abc@sub.x.com"], MAILBOX),
    ).toBeNull()
    // The same length as the mailbox's name: the id must not be cut out of someone else's address.
    expect(applicationIdFromAddresses(["xxxx+abc1@x.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["saaa+abc1@x.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["saad-abc1@x.com"], MAILBOX)).toBeNull()
  })

  it("uses the first address that fits, and skips the others", () => {
    expect(
      applicationIdFromAddresses(
        ["boss@x.com", "saad+first1@x.com", "saad+second@x.com"],
        MAILBOX,
      ),
    ).toBe("first1")
  })

  it("reads an address written with a name and angle brackets", () => {
    expect(
      applicationIdFromAddresses(['"Saad I." <saad+abc9@x.com>'], MAILBOX),
    ).toBe("abc9")
  })

  it("refuses an id with anything but letters and digits, and tries the next address", () => {
    expect(
      applicationIdFromAddresses(["saad+abc+def@x.com"], MAILBOX),
    ).toBeNull()
    expect(applicationIdFromAddresses(["saad+a-b@x.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["saad+a.b@x.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["saad+@x.com"], MAILBOX)).toBeNull()
    expect(
      applicationIdFromAddresses(["saad+../../etc@x.com"], MAILBOX),
    ).toBeNull()
    expect(
      applicationIdFromAddresses(
        ["saad+bad id@x.com", "saad+good1@x.com"],
        MAILBOX,
      ),
    ).toBe("good1")
  })

  it("refuses an address with extra at signs, control characters or hidden characters", () => {
    expect(
      applicationIdFromAddresses(["saad+abc@x.com@evil.com"], MAILBOX),
    ).toBeNull()
    expect(
      applicationIdFromAddresses(["saad+ab\u0000c@x.com"], MAILBOX),
    ).toBeNull()
    expect(applicationIdFromAddresses(["saad+ab​c@x.com"], MAILBOX)).toBeNull()
    expect(applicationIdFromAddresses(["saad+abc@x.com\n"], MAILBOX)).toBe(
      "abc",
    )
  })

  it("refuses a very long id and handles junk without throwing", () => {
    expect(
      applicationIdFromAddresses([`saad+${"a".repeat(65)}@x.com`], MAILBOX),
    ).toBeNull()
    expect(
      applicationIdFromAddresses(
        ["", "   ", "@", "+@", "<>", "a@b@c"] as string[],
        MAILBOX,
      ),
    ).toBeNull()
    expect(
      applicationIdFromAddresses(
        [null, 5, undefined] as unknown as string[],
        MAILBOX,
      ),
    ).toBeNull()
    expect(applicationIdFromAddresses([], MAILBOX)).toBeNull()
  })

  it("looks at a bounded number of addresses", () => {
    const many = Array.from({ length: 1000 }, (_, i) => `x${i}@y.com`)
    expect(
      applicationIdFromAddresses([...many, "saad+late1@x.com"], MAILBOX),
    ).toBeNull()
  })

  it("gives nothing for a mailbox that is not a plain address (or that already has a plus)", () => {
    expect(applicationIdFromAddresses(["saad+abc@x.com"], "")).toBeNull()
    expect(
      applicationIdFromAddresses(["saad+abc@x.com"], "not an address"),
    ).toBeNull()
    expect(
      applicationIdFromAddresses(["saad+jobs+abc@x.com"], "saad+jobs@x.com"),
    ).toBeNull()
  })
})
