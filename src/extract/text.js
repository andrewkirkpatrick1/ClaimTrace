// Collapses runs of whitespace (spaces, tabs, newlines) into single spaces and trims the ends
export function cleanText (text) {
  return text.replace(/\s+/g, ' ').trim()
}
