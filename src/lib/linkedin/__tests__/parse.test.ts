import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { parseLinkedInDate, parseLinkedInZip } from "../parse"

async function makeZip(
  files: Record<string, string | Buffer>,
): Promise<Buffer> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(files)) zip.file(name, content)
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
}

const POSITIONS_HEADER =
  "Company Name,Title,Description,Location,Started On,Finished On"

const utc = (y: number, m = 0, d = 1) => new Date(Date.UTC(y, m, d))

describe("parseLinkedInDate", () => {
  it.each([
    ["2019", utc(2019)],
    ["Jan 2022", utc(2022, 0)],
    ["January 2022", utc(2022, 0)],
    ["Sept 2021", utc(2021, 8)],
    ["sep. 2021", utc(2021, 8)],
    ["DEC 1999", utc(1999, 11)],
    ["Mar 5, 2023", utc(2023, 2, 5)],
    ["2022-03", utc(2022, 2)],
    ["2022-03-15", utc(2022, 2, 15)],
    ["  2020  ", utc(2020)],
  ])("parses %j", (input, expected) => {
    expect(parseLinkedInDate(input)).toEqual(expected)
  })

  it.each([
    "",
    "   ",
    "Present",
    "Foo 2022",
    "Jan",
    "2022-13",
    "12",
    "0001",
    "3000",
    "Feb 30, 2022",
  ])("returns null for %j", (input) => {
    expect(parseLinkedInDate(input)).toBeNull()
  })
})

describe("parseLinkedInZip positions", () => {
  it("reads a position and treats an empty Finished On as a current role", async () => {
    const zip = await makeZip({
      "Positions.csv": `${POSITIONS_HEADER}\nAcme,Engineer,Built things,Milan,Jan 2022,\nOld Co,Intern,,,2019,Aug 2020\n`,
    })
    const out = await parseLinkedInZip(zip)
    expect(out.positions).toEqual([
      {
        company: "Acme",
        role: "Engineer",
        location: "Milan",
        startDate: utc(2022, 0),
        endDate: null,
        description: "Built things",
      },
      {
        company: "Old Co",
        role: "Intern",
        location: null,
        startDate: utc(2019),
        endDate: utc(2020, 7),
        description: null,
      },
    ])
  })

  it("ignores a UTF-8 BOM before the first header", async () => {
    const zip = await makeZip({
      "Positions.csv": `﻿${POSITIONS_HEADER}\nAcme,Engineer,,,Jan 2022,\n`,
    })
    const out = await parseLinkedInZip(zip)
    expect(out.positions).toHaveLength(1)
    expect(out.positions[0].company).toBe("Acme")
  })

  it("keeps line breaks in a quoted multi-line description", async () => {
    const zip = await makeZip({
      "Positions.csv": `${POSITIONS_HEADER}\nAcme,Engineer,"Line one\r\nLine two, with a comma\nand ""quotes""",Milan,Jan 2022,\n`,
    })
    const [p] = (await parseLinkedInZip(zip)).positions
    expect(p.description).toBe('Line one\nLine two, with a comma\nand "quotes"')
  })

  it("leaves out a position with no Started On or an unreadable one", async () => {
    const zip = await makeZip({
      "Positions.csv": `${POSITIONS_HEADER}\nNoStart,Engineer,,,,\nBadStart,Engineer,,,someday,\nGood,Engineer,,,2020,\n`,
    })
    const out = await parseLinkedInZip(zip)
    expect(out.positions.map((p) => p.company)).toEqual(["Good"])
  })

  it("skips rows with neither company nor title and tolerates short rows", async () => {
    const zip = await makeZip({
      "Positions.csv": `${POSITIONS_HEADER}\n,,,,Jan 2022,\nShort Co,Dev\nFull,Dev,,,Jan 2020,\n`,
    })
    const out = await parseLinkedInZip(zip)
    expect(out.positions.map((p) => p.company)).toEqual(["Full"])
  })

  it("reads a year-only start and a Month Year end", async () => {
    const zip = await makeZip({
      "Positions.csv": `${POSITIONS_HEADER}\nAcme,Engineer,,,2019,Jan 2022\n`,
    })
    const [p] = (await parseLinkedInZip(zip)).positions
    expect(p.startDate).toEqual(utc(2019))
    expect(p.endDate).toEqual(utc(2022, 0))
  })
})

describe("parseLinkedInZip other files", () => {
  it("gives empty lists and nulls for missing files", async () => {
    const out = await parseLinkedInZip(
      await makeZip({ "Skills.csv": "Name\nTypeScript\n" }),
    )
    expect(out).toEqual({
      summary: null,
      location: null,
      positions: [],
      education: [],
      skills: ["TypeScript"],
      certifications: [],
      languages: [],
    })
  })

  it("reads the profile summary and location", async () => {
    const zip = await makeZip({
      "Profile.csv":
        'First Name,Summary,Geo Location,Headline\nAda,"Engineer\nwho codes",Milan Area,Dev\n',
    })
    const out = await parseLinkedInZip(zip)
    expect(out.summary).toBe("Engineer\nwho codes")
    expect(out.location).toBe("Milan Area")
  })

  it("reads education and skips rows without a school", async () => {
    const zip = await makeZip({
      "Education.csv":
        "School Name,Start Date,End Date,Notes,Degree Name,Activities\nPolimi,2014,2018,,BSc,\n,2010,2012,,MSc,\nNo Dates,,,,PhD,\n",
    })
    expect((await parseLinkedInZip(zip)).education).toEqual([
      {
        institution: "Polimi",
        degree: "BSc",
        startDate: utc(2014),
        endDate: utc(2018),
      },
      {
        institution: "No Dates",
        degree: "PhD",
        startDate: null,
        endDate: null,
      },
    ])
  })

  it("reads skills, trimming, dropping blanks and de-duplicating case-insensitively", async () => {
    const zip = await makeZip({
      "Skills.csv": "Name\n TypeScript \n\nPostgreSQL\ntypescript\n",
    })
    expect((await parseLinkedInZip(zip)).skills).toEqual([
      "TypeScript",
      "PostgreSQL",
    ])
  })

  it("reads certifications and keeps only http(s) urls", async () => {
    const zip = await makeZip({
      "Certifications.csv":
        "Name,Url,Authority,Started On,Finished On,License Number\nAWS SAA,https://aws.example/c,Amazon,Mar 2023,,\nBad Link,javascript:alert(1),,,,\n,https://x.example,,,,\n",
    })
    expect((await parseLinkedInZip(zip)).certifications).toEqual([
      {
        name: "AWS SAA",
        issuer: "Amazon",
        date: utc(2023, 2),
        url: "https://aws.example/c",
      },
      { name: "Bad Link", issuer: null, date: null, url: null },
    ])
  })

  it("reads languages", async () => {
    const zip = await makeZip({
      "Languages.csv":
        "Name,Proficiency\nEnglish,Native or bilingual proficiency\nItalian,\n",
    })
    expect((await parseLinkedInZip(zip)).languages).toEqual([
      { name: "English", proficiency: "Native or bilingual proficiency" },
      { name: "Italian", proficiency: null },
    ])
  })

  it("finds files in a subfolder, ignores case and skips macOS metadata", async () => {
    const zip = await makeZip({
      "__MACOSX/export/._skills.csv": "garbage",
      "export/._Skills.csv": "garbage",
      "export/skills.CSV": "Name\nGo\n",
    })
    expect((await parseLinkedInZip(zip)).skills).toEqual(["Go"])
  })

  it("trims header names", async () => {
    const zip = await makeZip({ "Skills.csv": " Name \nGo\n" })
    expect((await parseLinkedInZip(zip)).skills).toEqual(["Go"])
  })
})

describe("parseLinkedInZip errors and limits", () => {
  it("rejects a buffer that is not a ZIP", async () => {
    await expect(
      parseLinkedInZip(Buffer.from("this is not a zip file")),
    ).rejects.toThrow(/zip/i)
    await expect(parseLinkedInZip(Buffer.alloc(0))).rejects.toThrow(/zip/i)
  })

  it("rejects a ZIP that has none of the LinkedIn files", async () => {
    await expect(
      parseLinkedInZip(await makeZip({ "notes.txt": "hi" })),
    ).rejects.toThrow(/LinkedIn/)
  })

  it("names the file but not its content when a CSV is malformed", async () => {
    const zip = await makeZip({
      "Positions.csv": `${POSITIONS_HEADER}\nAcme,"Engineer SECRET-TEXT,,,Jan 2022,\n`,
    })
    const err = await parseLinkedInZip(zip).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toMatch(/Positions\.csv/)
    expect(err.message).not.toContain("SECRET-TEXT")
  })

  it("rejects an oversized upload", async () => {
    await expect(
      parseLinkedInZip(Buffer.alloc(50 * 1024 * 1024 + 1)),
    ).rejects.toThrow(/too large/i)
  })

  it("rejects a CSV that expands past the size limit (zip bomb)", async () => {
    const zip = await makeZip({
      "Skills.csv": `Name\n${"a".repeat(21 * 1024 * 1024)}\n`,
    })
    expect(zip.length).toBeLessThan(1024 * 1024)
    await expect(parseLinkedInZip(zip)).rejects.toThrow(/too large/i)
  })
})
