// The scan behind the route-guard tripwire (src/app/api/__tests__/guard-routes.test.ts).
// A tripwire for accidental additions, not a security boundary: someone who
// wants to get around it can. It reads a route file's text and returns what is
// wrong with it, or nothing.

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]
const NAME = `(${METHODS.join("|")})`

// The text with comments removed and the inside of strings blanked, so a
// guardRequest( in a comment or a string counts for nothing.
export function stripCommentsAndStrings(src: string): string {
  let out = ""
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const next = src[i + 1]
    if (c === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++
    } else if (c === "/" && next === "*") {
      i += 2
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++
      i += 2
    } else if (c === '"' || c === "'" || c === "`") {
      const quote = c
      out += quote
      i++
      while (i < src.length && src[i] !== quote) {
        if (src[i] === "\\") i++
        out += " "
        i++
      }
      out += quote
      i++
    } else {
      out += c
      i++
    }
  }
  return out
}

function closing(text: string, open: number, a: string, b: string): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === a) depth++
    else if (text[i] === b && --depth === 0) return i
  }
  return -1
}

const FIRST_STATEMENT = /^\s*(?:(?:const|let)\s+\w+\s*=\s*)?guardRequest\(/

export type Finding = string

export function scanRoute(source: string): Finding[] {
  const text = stripCommentsAndStrings(source)
  const found: Finding[] = []
  let handlers = 0

  if (/export\s*\*\s*(as\s+\w+\s*)?from/.test(text)) {
    found.push("export * from: handlers cannot be checked")
  }
  if (/export\s*\{[^}]*\}\s*from/.test(text)) {
    found.push("a re-export (export { ... } from): handlers cannot be checked")
  }
  for (const m of text.matchAll(/export\s*\{([^}]*)\}(?!\s*from)/g)) {
    if (new RegExp(`\\b${NAME}\\b`).test(m[1])) {
      found.push(
        "an export list names a handler (export { GET }): write it as a function",
      )
    }
  }

  const shapes = new RegExp(
    `export\\s+(?:async\\s+)?function\\s+${NAME}\\s*\\(|export\\s+const\\s+${NAME}\\s*[=:]`,
    "g",
  )
  for (const m of text.matchAll(shapes)) {
    handlers++
    const name = m[1] ?? m[2]
    const start = (m.index ?? 0) + m[0].length
    let bodyOpen: number
    if (m[0].includes("function")) {
      const closeParen = closing(text, start - 1, "(", ")")
      bodyOpen = text.indexOf("{", closeParen)
    } else {
      const rest = text.slice(start)
      const arrow = rest.search(/=>/)
      const fn = rest.search(/function\s*\w*\s*\(/)
      if (arrow === -1 && fn === -1) {
        found.push(`${name}: not a function or an arrow function`)
        continue
      }
      const at =
        fn !== -1 && (arrow === -1 || fn < arrow)
          ? start + closing(rest, rest.indexOf("(", fn), "(", ")") + 1
          : start + arrow + 2
      bodyOpen = at
      const after = text.slice(at).match(/^\s*(\{)/)
      if (!after) {
        found.push(`${name}: an arrow function with no body block`)
        continue
      }
      bodyOpen = at + (after[0].length - 1)
    }
    if (bodyOpen < 0 || text[bodyOpen] !== "{") {
      found.push(`${name}: no function body found`)
      continue
    }
    const end = closing(text, bodyOpen, "{", "}")
    const body = text.slice(bodyOpen + 1, end === -1 ? undefined : end)
    if (!FIRST_STATEMENT.test(body)) {
      found.push(`${name}: guardRequest(...) is not the first statement`)
    }
  }

  if (handlers === 0 && found.length === 0) {
    found.push(
      "no recognised handler (GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS)",
    )
  }
  if (handlers > 0 && !text.includes("guardRequest")) {
    found.push("guardRequest is not imported")
  }
  return found
}

export const isRouteFile = (name: string): boolean =>
  /^route\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(name)
