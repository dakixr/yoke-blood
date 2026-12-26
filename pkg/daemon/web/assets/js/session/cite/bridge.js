// Lets the prompt box and the conversation, which are apart in the page, call each other.
function channel() {
  let handler = null;
  return {
    /** The last one to listen gets the calls, until it stops. */
    listen(next) {
      handler = next;
      return () => { if (handler === next) handler = null; };
    },
    call: (...values) => handler?.(...values),
  };
}

/** `call({ text, source }, before)` shows the passage in the conversation. */
export const showCitation = channel();
/** `call()` goes to the end of the conversation. */
export const showLatest = channel();
/** `call()` sends the prompt as Enter would. */
export const sendPrompt = channel();
