/**
 * Sends a message with `send`, which answers whether it was sent, at once or later, and tells
 * `settle` as soon as that is known (#289). A `send` that throws or fails was not sent: `settle`
 * hears `false`, and the error goes on to the caller. Answers as `send` did.
 */
export function whenSent(
  send: () => boolean | Promise<boolean>,
  settle: (sent: boolean) => void,
): boolean | Promise<boolean> {
  let sent: boolean | Promise<boolean>;
  try {
    sent = send();
  } catch (error) {
    settle(false);
    throw error;
  }
  if (typeof sent === "boolean") {
    settle(sent);
    return sent;
  }
  return sent.then(
    (done) => {
      settle(done);
      return done;
    },
    (error: unknown) => {
      settle(false);
      throw error;
    },
  );
}
