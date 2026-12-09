import { appUrl } from "../shares";

/** What the invitee will see, and that the owner has to tell them: no email is sent. */
export function ShareInviteNotes() {
  return (
    <>
      <p className="banner banner-warn">
        The person you invite will see this stream&apos;s messages, including any verification or
        login codes, both existing messages and new ones as they arrive.
      </p>
      <p className="hint">
        No email is sent. After inviting, send the person the app URL ({appUrl()}) and ask them to
        sign in with this email address.
      </p>
    </>
  );
}
