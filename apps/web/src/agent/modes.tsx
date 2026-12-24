import type { PermissionMode } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";

const words = strings.agent;
export const allModes: PermissionMode[] = ["ask", "accept-edits", "auto-run", "plan"];

/** The mode of a conversation, changed from its message box. */
export function ModePicker({ mode, inShell = false, onSelect }: { mode: PermissionMode; /** Its commands run in the built-in shell. */ inShell?: boolean; onSelect: (mode: PermissionMode) => void }) {
  return (
    <><Popover menu label={words.mode} button={{ look: "quiet", small: true, className: "picker picker-mode", needsServer: true, hint: words.modeHelp[mode], "aria-label": `${words.mode}: ${words.modes[mode]}`, children: <><span className="picker-text">{words.modes[mode]}</span><Icon name="chevronDown" size={12} /></> }}>
      {(close) => <>{allModes.map((each) => <MenuItem key={each} checked={each === mode} onSelect={() => { close(); if (each !== mode) onSelect(each); }}>{words.modes[each]}<small>{words.modeHelp[each]}</small></MenuItem>)}{inShell && <p className="menu-note">{strings.commands.inShell}. {strings.commands.shellHelp}</p>}</>}
    </Popover>{inShell && <span className="place-note" title={strings.commands.shellHelp}>{strings.commands.inShell}</span>}</>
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
