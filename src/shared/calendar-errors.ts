/**
 * Message of the error `calendar:connect` rejects with when classic Outlook is open but cannot be
 * attached yet. Shared so the renderer can tell it apart from other local Outlook connect
 * failures (Electron wraps the message, so match with `includes`).
 */
export const OUTLOOK_STARTING_MESSAGE =
  'Classic Outlook is still starting. Wait a minute or two, then try again.'
