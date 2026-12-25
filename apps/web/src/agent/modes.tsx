import type { CommandStatus, PermissionMode } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";

const words = strings.agent;
export const allModes: PermissionMode[] = ["ask", "accept-edits", "auto-run", "plan"];

/** Where commands run, in a few words. Nothing for the usual place. The name of a computer comes from a person and is only ever text. */
export function placeWords(commands: CommandStatus | undefined): { line: string; help: string } | null {
  if (commands?.engine === "built-in" && !commands.device) return { line: strings.commands.inShell, help: strings.commands.shellHelp };
  // Only a runner works on a copy. In a folder on a computer commands run in the folder itself.
  if (commands?.device && commands.engine !== "runner") return { line: strings.commands.on(commands.device.name), help: strings.folders.commandsThere(commands.device.name) };
  return commands?.device ? { line: strings.commands.on(commands.device.name), help: strings.commands.onHelp(commands.device.name) } : null;
}
/** The mode of a conversation, changed from its message box. */
export function ModePicker({ mode, commands, onSelect }: { mode: PermissionMode; /** Where its commands run. */ commands?: CommandStatus | undefined; onSelect: (mode: PermissionMode) => void }) {
  const place = placeWords(commands);
  return (
    <><Popover menu label={words.mode} button={{ look: "quiet", small: true, className: "picker picker-mode", needsServer: true, hint: words.modeHelp[mode], "aria-label": `${words.mode}: ${words.modes[mode]}`, children: <><span className="picker-text">{words.modes[mode]}</span><Icon name="chevronDown" size={12} /></> }}>
      {(close) => <>{allModes.map((each) => <MenuItem key={each} checked={each === mode} onSelect={() => { close(); if (each !== mode) onSelect(each); }}>{words.modes[each]}<small>{words.modeHelp[each]}</small></MenuItem>)}{place && <p className="menu-note" dir="auto">{place.line}. {place.help}</p>}</>}
    </Popover>{place && <span className="place-note" dir="auto" title={place.help}>{place.line}</span>}</>
  );
}

/** The same choice written out, for starting work. */
export function ModeChoice({ modes = allModes, value, onChange }: { modes?: PermissionMode[]; value: PermissionMode; onChange: (mode: PermissionMode) => void }) {
  return (
    <fieldset className="mode-choice">
      <legend>{words.mode}</legend>
      {modes.map((mode) => (
        <label key={mode} className="radio-card">
          <input type="radio" name="mode" checked={mode === value} onChange={() => onChange(mode)} />
          <span><strong>{words.modes[mode]}</strong><small>{words.modeHelp[mode]}</small></span>
        </label>
      ))}
    </fieldset>
  );
}
