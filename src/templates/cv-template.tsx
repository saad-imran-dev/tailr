import type { TailoredCV } from "@/lib/types"

type ProfileHeader = {
  name: string
  email: string
  phone: string | null
  location: string | null
  githubUrl: string | null
  linkedinUrl: string | null
  portfolioUrl: string | null
}

// Only web and mail links become links; anything else (javascript:, data:, file:,
// a bare "github.com/x") is printed as plain text.
function safeHref(url: string): string | null {
  try {
    const { protocol } = new URL(url.trim())
    return ["http:", "https:", "mailto:"].includes(protocol) ? url.trim() : null
  } catch {
    return null
  }
}

function formatRange(start: string, end: string | null) {
  const s = start.slice(0, 7)
  const e = end ? end.slice(0, 7) : "Present"
  return `${s} – ${e}`
}

export function CVTemplate({
  profile,
  tailored,
}: {
  profile: ProfileHeader
  tailored: TailoredCV
}) {
  const skillsByCategory: Record<string, string[]> = {}
  for (const s of tailored.selectedSkills) {
    if (!skillsByCategory[s.category]) skillsByCategory[s.category] = []
    skillsByCategory[s.category].push(s.name)
  }

  return (
    <article
      className="cv-doc mx-auto bg-white text-black"
      style={{
        maxWidth: "800px",
        padding: "48px",
        fontFamily: "Georgia, 'Times New Roman', serif",
        fontSize: "11pt",
        lineHeight: 1.4,
      }}
    >
      {/* HEADER */}
      <header
        style={{
          borderBottom: "2px solid #111",
          paddingBottom: 12,
          marginBottom: 16,
        }}
      >
        <h1 style={{ fontSize: "22pt", fontWeight: 700, margin: 0 }}>
          {profile.name}
        </h1>
        <div style={{ marginTop: 6, fontSize: "10pt", color: "#333" }}>
          {[profile.email, profile.phone, profile.location]
            .filter(Boolean)
            .join("  •  ")}
        </div>
        <div style={{ marginTop: 2, fontSize: "10pt", color: "#333" }}>
          {[
            profile.githubUrl && { label: "GitHub", url: profile.githubUrl },
            profile.linkedinUrl && {
              label: "LinkedIn",
              url: profile.linkedinUrl,
            },
            profile.portfolioUrl && {
              label: "Portfolio",
              url: profile.portfolioUrl,
            },
          ]
            .filter(Boolean)
            .map((l, i, arr) => {
              const link = l as { label: string; url: string }
              const href = safeHref(link.url)
              return (
                <span key={link.url}>
                  {href ? (
                    <a
                      href={href}
                      style={{ color: "#0645ad", textDecoration: "none" }}
                    >
                      {link.label}
                    </a>
                  ) : (
                    link.label
                  )}
                  {i < arr.length - 1 ? "  •  " : ""}
                </span>
              )
            })}
        </div>
      </header>

      {/* SUMMARY */}
      {tailored.selectedSummary && (
        <Section title="Summary">
          <p style={{ margin: 0 }}>{tailored.selectedSummary}</p>
        </Section>
      )}

      {/* EDUCATION */}
      {tailored.selectedEducation.length > 0 && (
        <Section title="Education">
          {tailored.selectedEducation.map((ed, i) => (
            <div
              key={i}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                marginBottom: 4,
              }}
            >
              <div>
                <strong>{ed.institution}</strong>
                {ed.country ? `, ${ed.country}` : ""}
                {" — "}
                {ed.degree}
                {ed.field ? `, ${ed.field}` : ""}
              </div>
              <div style={{ fontSize: "10pt", color: "#555" }}>
                {formatRange(ed.startDate, ed.endDate)}
              </div>
            </div>
          ))}
        </Section>
      )}

      {/* EXPERIENCE */}
      {tailored.selectedExperiences.length > 0 && (
        <Section title="Experience">
          {tailored.selectedExperiences.map((e, i) => (
            <div key={i} style={{ marginBottom: 10 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "baseline",
                }}
              >
                <div>
                  <strong>{e.role}</strong>
                  {", "}
                  {e.company}
                  {e.location ? `, ${e.location}` : ""}
                </div>
                <div style={{ fontSize: "10pt", color: "#555" }}>
                  {formatRange(e.startDate, e.endDate)}
                </div>
              </div>
              <ul
                style={{
                  margin: "4px 0 0 18px",
                  padding: 0,
                  listStyleType: "disc",
                }}
              >
                {e.bullets.map((b, j) => (
                  <li key={j} style={{ marginBottom: 2 }}>
                    {b}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Section>
      )}

      {/* SKILLS */}
      {Object.keys(skillsByCategory).length > 0 && (
        <Section title="Skills">
          <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
            {Object.entries(skillsByCategory).map(([cat, names]) => (
              <li key={cat} style={{ marginBottom: 2 }}>
                <strong>{cat}: </strong>
                {names.join(", ")}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* PROJECTS */}
      {tailored.selectedProjects.length > 0 && (
        <Section title="Projects">
          {tailored.selectedProjects.map((p, i) => (
            <div key={i} style={{ marginBottom: 10 }}>
              <div>
                <strong>{p.name}</strong>
                {p.link ? (
                  <>
                    {"  "}
                    {safeHref(p.link) ? (
                      <a
                        href={p.link.trim()}
                        style={{
                          color: "#0645ad",
                          textDecoration: "none",
                          fontSize: "10pt",
                        }}
                      >
                        {p.link}
                      </a>
                    ) : (
                      <span style={{ fontSize: "10pt" }}>{p.link}</span>
                    )}
                  </>
                ) : null}
              </div>
              <div style={{ fontSize: "10pt", color: "#555" }}>
                {p.techUsed}
              </div>
              <p style={{ margin: "2px 0 0 0" }}>{p.description}</p>
              {p.bullets.length > 0 && (
                <ul
                  style={{
                    margin: "4px 0 0 18px",
                    padding: 0,
                    listStyleType: "disc",
                  }}
                >
                  {p.bullets.map((b, j) => (
                    <li key={j} style={{ marginBottom: 2 }}>
                      {b}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </Section>
      )}
    </article>
  )
}

function Section({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section data-section={title.toLowerCase()} style={{ marginTop: 14 }}>
      <h2
        style={{
          fontSize: "12pt",
          textTransform: "uppercase",
          letterSpacing: "0.08em",
          borderBottom: "1px solid #999",
          margin: "0 0 6px 0",
          paddingBottom: 2,
        }}
      >
        {title}
      </h2>
      {children}
    </section>
  )
}
