// Shared meeting-link extraction for calendar providers. The two patterns differ on
// purpose: a location field is often a comma-separated list, while a description or
// notes body is usually HTML, quoted text, or plain text with links in angle brackets
// ("Join the meeting<https://…>", as Outlook writes them).

const LOCATION_MEETING_URL =
  /https?:\/\/[^\s,]*(zoom\.us\/j|teams\.microsoft\.com\/l\/meetup-join|meet\.google\.com|webex\.com\/meet)[^\s,]*/i

const BODY_MEETING_URL =
  /https?:\/\/[^\s<>"']*(zoom\.us\/j|teams\.microsoft\.com\/l\/meetup-join|meet\.google\.com|webex\.com\/meet)[^\s<>"']*/i

/** A meeting link in a short field such as a location or URL. */
export function extractMeetingUrlFromLocation(text: string | null | undefined): string | null {
  return text?.match(LOCATION_MEETING_URL)?.[0] ?? null
}

/** A meeting link in a longer body such as a description or notes. */
export function extractMeetingUrlFromBody(text: string | null | undefined): string | null {
  return text?.match(BODY_MEETING_URL)?.[0] ?? null
}
