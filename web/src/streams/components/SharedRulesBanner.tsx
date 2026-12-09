import { rulesChangeWarning } from "../shares";

/** Shown in the rule editor when other people can currently see this stream's messages. */
export function SharedRulesBanner({ activeCount }: { activeCount: number | null }) {
  if (!activeCount) return null;
  return <p className="banner banner-warn">{rulesChangeWarning(activeCount)}.</p>;
}
