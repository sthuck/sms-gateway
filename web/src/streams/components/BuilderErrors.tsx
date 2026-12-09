import type { ProblemFieldError } from "../../api/types";

type Props = {
  message: string | null;
  unplaced: readonly ProblemFieldError[];
};

/** Save failure and any field errors that have no inline input to attach to. */
export function BuilderErrors({ message, unplaced }: Props) {
  return (
    <>
      {message ? (
        <p className="banner banner-error" role="alert">
          {message}
        </p>
      ) : null}
      {unplaced.length > 0 ? (
        <ul className="banner banner-error" role="alert">
          {unplaced.map((error) => (
            <li key={`${error.path}:${error.message}`}>
              {error.path}: {error.message}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
