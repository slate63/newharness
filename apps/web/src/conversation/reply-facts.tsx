import { strings } from "../strings.ts";
import { formatRate, formatTiming, formatTokens } from "../ui/format.ts";
import { Popover } from "../ui/popover.tsx";
import type { Step } from "./history.ts";
import { replyStats, type Totals } from "./reply-stats.ts";

const words = strings.performance;

export const Fact = ({ name, value }: { name: string; value: string }) => <div><dt>{name}</dt><dd>{value}</dd></div>;
/** Rows of a `dl`, only for what is known. */
export function Facts({ of: { read, cached, written, speed, times } }: { of: Totals }) {
  return (
    <>
      {read !== null && <Fact name={words.read} value={formatTokens(read)} />}
      {cached !== null && <Fact name={words.cached} value={formatTokens(cached)} />}
      {written !== null && <Fact name={words.written} value={formatTokens(written)} />}
      {speed !== null && <Fact name={words.speed} value={words.perSecond(formatRate(speed))} />}
      {times && (
        <>
          <Fact name={words.waited} value={formatTiming(times.waitedMs)} />
          <Fact name={words.first} value={formatTiming(times.firstMs)} />
          <Fact name={words.writing} value={formatTiming(times.writeMs)} />
        </>
      )}
    </>
  );
}

/** Below a finished reply: what it took, and all of it on a click. */
export function ReplyFacts({ steps }: { steps: Step[] }) {
  const stats = replyStats(steps);
  if (!stats) return null;
  const { requests, read, written, totalMs, otherMs } = stats;
  const short = [...(read === null || written === null ? [] : [words.in(formatTokens(read)), words.out(formatTokens(written))]), ...(totalMs === null ? [] : [formatTiming(totalMs)])].join(" · ");
  return (
    <Popover label={words.reply} button={{ look: "quiet", small: true, className: "reply-facts", "aria-label": `${words.reply}: ${short}`, hint: words.replyHint, children: short }}>
      {() => (
        <div className="stats-box">
          <p className="stats-box-head">{words.reply}</p>
          <dl>
            <Fact name={words.requests} value={String(requests)} />
            <Facts of={stats} />
            {otherMs !== null && <Fact name={words.other} value={formatTiming(otherMs)} />}
            {totalMs !== null && <Fact name={words.total} value={formatTiming(totalMs)} />}
          </dl>
          {requests > 1 && <p className="help">{words.again}</p>}
        </div>
      )}
    </Popover>
  );
}
