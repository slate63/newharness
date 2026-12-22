import type { UserSettings } from "@newharness/protocol";
import { useId } from "react";
import { strings } from "../strings.ts";
import { useChosenTheme, useDeviceDark } from "./theme.ts";

const words = strings.general;
const themes: UserSettings["theme"][] = ["system", "light", "dark"];

/** The three themes side by side. `small` is the quiet row above the sign-in box; otherwise each one shows a sample. */
export function ThemeChoice({ onChoose, small = false }: { onChoose: (theme: UserSettings["theme"]) => void; small?: boolean }) {
  const name = useId();
  const chosen = useChosenTheme();
  const deviceDark = useDeviceDark();
  return (
    <div className={small ? "segments theme-row" : "theme-cards"} role="radiogroup" aria-label={words.theme}>
      {themes.map((theme) => {
        const input = <input type="radio" name={name} value={theme} checked={theme === chosen} onChange={() => onChoose(theme)} />;
        if (small) return <label key={theme} className="segment">{input}<span>{words.themes[theme]}</span></label>;
        return (
          <label key={theme} className="theme-card">
            <span className="theme-samples" aria-hidden="true">
              {theme !== "dark" && <Sample scheme="light" />}
              {theme !== "light" && <Sample scheme="dark" />}
            </span>
            <span className="theme-name">{input}<span><strong>{words.themes[theme]}</strong>{theme === "system" && <small>{words.deviceNow(deviceDark)}</small>}</span></span>
          </label>
        );
      })}
    </div>
  );
}

/** A tiny page in the colours of one theme, whichever is in use around it. */
const Sample = ({ scheme }: { scheme: "light" | "dark" }) => <span className="theme-sample" data-scheme={scheme}><i /><i /><i /></span>;
