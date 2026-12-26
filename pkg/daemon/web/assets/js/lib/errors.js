/** What to tell the user about a failure. The request ID finds it in the daemon's log. */
export function errorMessage(error) {
  const message = error?.message || String(error);
  return error?.requestID ? `${message} (${error.requestID})` : message;
}
