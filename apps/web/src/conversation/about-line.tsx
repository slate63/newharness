import { strings } from "../strings.ts";
import { IconButton } from "../ui/button.tsx";
import { Icon } from "../ui/icons.tsx";

const words = strings.items.marking;
const longest = 80;
/** The beginning of a passage in one line. It is text wherever it came from, and never drawn as anything else. */
export function shortPassage(text: string): string {
  const letters = [...text.slice(0, 1000).trim().replace(/\s+/g, " ")];
  return letters.length > longest ? `${letters.slice(0, longest).join("")}…` : letters.join("");
}

/** Says which passage of an item a message is about. */
export function AboutLine({ about: { title, text }, onRemove }: { about: { title: string; text: string }; onRemove?: () => void }) {
  return (
    <div className="about-line">
      <Icon name="point" size={16} />
      <span className="about-passage" title={title || strings.panel.untitled}>{words.about(shortPassage(text))}</span>
      {onRemove && <IconButton small icon="close" label={words.remove} onClick={onRemove} />}
    </div>
  );
}
