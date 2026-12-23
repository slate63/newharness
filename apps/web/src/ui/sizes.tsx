import type { LeaveOut, Sizes } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { formatBytes, formatNumber } from "./format.ts";

const words = strings.files.sizes;

/** The size of what will be packed. Without some of it the number of files is not known, so only the size is said. */
export function sizeLine(sizes: Sizes, leaveOut: LeaveOut): string {
  const less = (leaveOut.includes("git") ? sizes.gitBytes : 0) + (leaveOut.includes("packages") ? sizes.packageBytes : 0);
  return words.line(sizes.whole, formatBytes(sizes.bytes - less), less ? null : words.files(sizes.files, formatNumber(sizes.files)));
}

/** Git history and installed packages, each with its size and a tick. One that there is nothing of is not shown. */
export function SizeChoice({ sizes, leaveOut, onChange }: { sizes: Pick<Sizes, "gitBytes" | "packageBytes">; leaveOut: LeaveOut; onChange: (leaveOut: LeaveOut) => void }) {
  const parts = [{ part: "git", bytes: sizes.gitBytes }, { part: "packages", bytes: sizes.packageBytes }] as const;
  return parts.filter(({ bytes }) => bytes > 0).map(({ part, bytes }) => (
    <label key={part} className="radio">
      <input type="checkbox" checked={!leaveOut.includes(part)} onChange={(event) => onChange(event.target.checked ? leaveOut.filter((each) => each !== part) : [...leaveOut, part])} />
      <span>{words.part(words[part], formatBytes(bytes))}</span>
    </label>
  ));
}
