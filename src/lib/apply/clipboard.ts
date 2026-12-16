// Copies text to the clipboard. False when the browser refuses (no permission,
// an insecure page): the page then says so and the text can be selected by hand.
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
