// What a log line may say about an error: its kind and code, never its message
// or the object, which can carry the model's raw output, the prompt (your
// profile) or a key.
export function errorLabel(err: unknown): string {
  const e = err as { name?: unknown; code?: unknown; status?: unknown } | null
  const name = typeof e?.name === "string" ? e.name : "Error"
  const code =
    typeof e?.code === "string" || typeof e?.code === "number"
      ? String(e.code)
      : typeof e?.status === "number"
        ? String(e.status)
        : "none"
  return `${name} ${code}`
}
