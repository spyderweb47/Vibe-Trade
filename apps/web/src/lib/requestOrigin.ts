/**
 * Origin-conversation tracking for in-flight /chat requests.
 *
 * Problem this solves:
 *   User sends "fetch AAPL" on conversation A. While the backend is
 *   processing, they switch to conversation B. When the response
 *   finally arrives, the tool handlers fire against the currently-
 *   active conversation (B) and the chart appears there — in the
 *   wrong session.
 *
 * Solution:
 *   Before each sendChat, the caller records the CURRENT
 *   activeConversationId here. Tool handlers read the origin at
 *   dispatch time and, if it no longer matches the active
 *   conversation, route their mutations to the origin conversation's
 *   persisted snapshot directly (without touching live state).
 *
 *   Clean via clearRequestOrigin() in every finally block so stale
 *   ids don't leak into subsequent requests.
 */

let _origin: string | null = null;

export function setRequestOrigin(conversationId: string | null): void {
  _origin = conversationId;
}

export function getRequestOrigin(): string | null {
  return _origin;
}

export function clearRequestOrigin(): void {
  _origin = null;
}
