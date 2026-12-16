import { describe, expect, it } from "vitest"
import {
  countriesIn,
  fold,
  hasBroadScope,
  indeedCountry,
  locationsAgree,
  placeCodes,
  placeMatches,
} from "../geo"

const codes = (text: string) => [...countriesIn(text)].sort()

describe("fold", () => {
  it("is case- and accent-insensitive", () => {
    expect(fold("Zürich")).toBe("zurich")
    expect(fold("MÜNCHEN")).toBe("munchen")
    expect(fold("España")).toBe("espana")
    expect(fold("Straße")).toBe("strasse")
    expect(fold("Éire")).toBe("eire")
  })
})

describe("countriesIn: names in English and in the local language", () => {
  it.each([
    ["Italy", ["IT"]],
    ["Italia", ["IT"]],
    ["ITALIA", ["IT"]],
    ["Milan, Italy", ["IT"]],
    ["Milano, LOM, Italy", ["IT"]],
    ["Stezzano, LOM, Italy", ["IT"]],
    ["Roma", ["IT"]],
    ["Rome", ["IT"]],
    ["Torino", ["IT"]],
    ["Turin", ["IT"]],
    ["Napoli", ["IT"]],
    ["Firenze", ["IT"]],
    ["Bologna", ["IT"]],
    ["Genova", ["IT"]],
    ["Lazio", ["IT"]],
    ["Lombardia", ["IT"]],
    ["Lombardy", ["IT"]],
    ["Piemonte", ["IT"]],
    ["Emilia-Romagna", ["IT"]],
    ["Deutschland", ["DE"]],
    ["Germany", ["DE"]],
    ["München", ["DE"]],
    ["Munchen", ["DE"]],
    ["Muenchen", ["DE"]],
    ["Munich, Bavaria", ["DE"]],
    ["Köln", ["DE"]],
    ["Koln", ["DE"]],
    ["Berlin", ["DE"]],
    ["Wien", ["AT"]],
    ["Vienna, Österreich", ["AT"]],
    ["Amsterdam", ["NL"]],
    ["Nederland", ["NL"]],
    ["The Netherlands", ["NL"]],
    ["España", ["ES"]],
    ["Espana", ["ES"]],
    ["Barcelona, Spain", ["ES"]],
    ["Madrid", ["ES"]],
    ["Dublin, Ireland", ["IE"]],
    ["Éire", ["IE"]],
    ["Zürich, Schweiz", ["CH"]],
    ["Warszawa, Polska", ["PL"]],
    ["Bruxelles", ["BE"]],
    ["Lisboa", ["PT"]],
    ["Paris, France", ["FR"]],
    ["London, UK", ["GB"]],
    ["England", ["GB"]],
    ["Northern Ireland", ["GB"]],
    ["Remote - US", ["US"]],
    ["USA Only", ["US"]],
    ["United States", ["US"]],
    ["New York, NY", ["US"]],
  ])("%j names %j", (text, expected) => {
    expect(codes(text)).toEqual(expected)
  })

  it("matches whole words only", () => {
    expect(codes("Romania")).toEqual(["RO"])
    expect(codes("Italyx")).toEqual([])
    expect(codes("Milanese cuisine")).toEqual([])
    expect(codes("Berliner Strasse")).toEqual([])
    expect(codes("Paristown")).toEqual([])
  })

  it("reads two-letter country codes only as uppercase words", () => {
    expect(codes("Milan, IT")).toEqual(["IT"])
    expect(codes("Remote - US")).toEqual(["US"])
    expect(codes("Berlin, DE")).toEqual(["DE"])
    expect(codes("we are in it for us")).toEqual([])
    expect(codes("de la ville")).toEqual([])
    expect(codes("ITALY")).toEqual(["IT"])
  })

  it("names more than one country when the text does", () => {
    expect(codes("Milan, Italy / Berlin, Germany")).toEqual(["DE", "IT"])
    expect(codes("Munich or Amsterdam")).toEqual(["DE", "NL"])
  })

  it("gives the longest phrase priority: Northern Ireland is the UK, not Ireland", () => {
    expect(codes("Belfast, Northern Ireland")).toEqual(["GB"])
    expect(codes("Dublin, Ireland and Belfast, Northern Ireland")).toEqual([
      "GB",
      "IE",
    ])
  })

  it("returns nothing for text it does not know, and for empty text", () => {
    expect(codes("Stezzano")).toEqual([])
    expect(codes("Telgate, LOM")).toEqual([])
    expect(codes("")).toEqual([])
    expect(codes("   ")).toEqual([])
    expect(codes("Anywhere")).toEqual([])
    expect(codes("Remote")).toEqual([])
  })
})

describe("hasBroadScope", () => {
  it.each([
    ["Europe", true],
    ["Remote - EU", true],
    ["EMEA", true],
    ["Worldwide", true],
    ["Anywhere in the world", true],
    ["Global", true],
    ["Milan, Italy", false],
    ["Remote - US", false],
    ["", false],
    ["Europeana Street", false],
  ])("%j is %s", (text, expected) => {
    expect(hasBroadScope(text)).toBe(expected)
  })
})

describe("placeCodes", () => {
  it("maps profile countries and locations to codes and skips unknown names", () => {
    expect(
      [...placeCodes(["Italy", "Milan", "Berlin", "Wakanda"])].sort(),
    ).toEqual(["DE", "IT"])
    expect([...placeCodes([])]).toEqual([])
    expect([...placeCodes(["Italia", "  ", ""])]).toEqual(["IT"])
  })
})

describe("placeMatches", () => {
  it("finds a profile term as whole words in the text, ignoring case and accents", () => {
    expect(placeMatches("Zurich, CH", ["Zürich"])).toBe(true)
    expect(placeMatches("Stezzano, LOM, Italy", ["Stezzano"])).toBe(true)
    expect(placeMatches("Stezzano", ["stezz"])).toBe(false)
    expect(placeMatches("", ["Milan"])).toBe(false)
    expect(placeMatches("Milan", [])).toBe(false)
    expect(placeMatches("New York", ["new york"])).toBe(true)
  })
})

describe("indeedCountry", () => {
  it("gives the Indeed country name for a code", () => {
    expect(indeedCountry("IT")).toBe("italy")
    expect(indeedCountry("DE")).toBe("germany")
    expect(indeedCountry("NL")).toBe("netherlands")
    expect(indeedCountry("ES")).toBe("spain")
    expect(indeedCountry("IE")).toBe("ireland")
    expect(indeedCountry("GB")).toBe("united kingdom")
    expect(indeedCountry("US")).toBe("usa")
    expect(indeedCountry("ZZ")).toBeUndefined()
  })

  it("only gives names the sidecar accepts (lower-case letters, spaces and /)", () => {
    for (const code of [
      "IT",
      "DE",
      "NL",
      "ES",
      "IE",
      "FR",
      "PT",
      "AT",
      "BE",
      "PL",
      "CH",
      "GB",
      "US",
    ]) {
      expect(indeedCountry(code)).toMatch(/^[a-z][a-z /]{1,29}$/)
    }
  })
})

describe("locationsAgree", () => {
  const agree = (
    a: string | null,
    b: string | null,
    ra: boolean | null = false,
    rb: boolean | null = false,
  ) => locationsAgree(a, b, ra, rb)

  it("agrees for the same country or city, in any spelling", () => {
    expect(agree("Milan, Italy", "Milano, LOM, Italy")).toBe(true)
    expect(agree("Milan", "Milano")).toBe(true)
    expect(agree("Rome", "Torino")).toBe(true) // both Italy
    expect(agree("Stezzano, LOM, Italy", "Stezzano")).toBe(true)
    expect(agree("Berlin", "München, Germany")).toBe(true)
  })

  it("disagrees for different countries, whatever the city", () => {
    expect(agree("Berlin, Germany", "Milan, Italy")).toBe(false)
    expect(agree("Amsterdam", "Madrid")).toBe(false)
    expect(agree("Dublin, Ireland", "Belfast, Northern Ireland")).toBe(false)
  })

  it("agrees when one location is empty or the job is remote", () => {
    expect(agree(null, "Milan, Italy")).toBe(true)
    expect(agree("  ", "Milan, Italy")).toBe(true)
    expect(agree("Milan", "")).toBe(true)
    expect(agree("Berlin, Germany", "Remote", false, true)).toBe(true)
    expect(agree("Berlin, Germany", "Milan, Italy", true, false)).toBe(true)
    expect(agree("Remote - EU", "Milan, Italy")).toBe(true)
    expect(agree("Berlin", "Milan", null, true)).toBe(true)
  })

  it("disagrees for two unknown places that differ, and agrees when the first part matches", () => {
    expect(agree("Stezzano", "Telgate")).toBe(false)
    expect(agree("Stezzano, LOM", "Stezzano, Italy")).toBe(true)
    expect(agree("Stezzano, LOM, Italy", "Mapello, LOM, Italy")).toBe(true) // same country
    expect(agree("Springfield", "Rotterdam")).toBe(false)
  })
})
