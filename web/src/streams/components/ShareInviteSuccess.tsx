import { appUrl } from "../shares";

type Props = {
  email: string;
  onAnother: () => void;
  onDone: () => void;
};

/**
 * The same text for every invite: nothing here depends on whether the invitee has an account.
 */
export function ShareInviteSuccess({ email, onAnother, onDone }: Props) {
  return (
    <div>
      <p className="banner banner-ok" role="status">
        Invite created for {email}.
      </p>
      <p>
        No email was sent. Send {email} the app URL ({appUrl()}) and ask them to sign in with that
        email address.
      </p>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onAnother}>
          Invite another person
        </button>
        <button type="button" className="btn btn-primary" autoFocus onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
