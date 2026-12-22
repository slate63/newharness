import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { TextField } from "../ui/field.tsx";
import { newPair, type NamedValue } from "./form.ts";

const words = strings.connectors;

/** A value that is kept secret: typed into a password field, and afterwards only known to be there. */
export function SecretField({ label, help, saved, value, onChange, onReplace }: { label: string; help?: string | undefined; saved: boolean; value: string; onChange: (value: string) => void; onReplace: () => void }) {
  if (!saved) return <TextField label={label} help={help} type="password" autoComplete="off" value={value} onChange={onChange} maxLength={20_000} />;
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="saved-value"><span>{words.savedValue}</span><Button small onClick={onReplace} aria-label={words.replaceLabel(label)}>{words.replace}</Button></div>
      {help && <p className="help">{help}</p>}
    </div>
  );
}

/** Environment variables or headers, each with a switch that keeps its value out of sight. */
export function NamedValues({ title, pairs, onChange }: { title: string; pairs: NamedValue[]; onChange: (pairs: NamedValue[]) => void }) {
  const update = (key: number, change: Partial<NamedValue>): void => onChange(pairs.map((pair) => (pair.key === key ? { ...pair, ...change } : pair)));
  return (
    <fieldset className="pairs">
      <legend>{title}</legend>
      {pairs.map((pair) => (
        <div key={pair.key} className="pair">
          <TextField label={words.pairName} value={pair.name} onChange={(name) => update(pair.key, { name })} spellCheck={false} autoCapitalize="none" autoComplete="off" maxLength={200} />
          {pair.secret
            ? <SecretField label={words.pairValue} saved={pair.saved} value={pair.value} onChange={(value) => update(pair.key, { value })} onReplace={() => update(pair.key, { saved: false })} />
            : <TextField label={words.pairValue} value={pair.value} onChange={(value) => update(pair.key, { value })} spellCheck={false} autoComplete="off" maxLength={4000} />}
          <label className="radio"><input type="checkbox" checked={pair.secret} onChange={(event) => update(pair.key, { secret: event.target.checked, saved: false })} />{words.secret}</label>
          <IconButton small icon="close" label={words.removePair(pair.name)} onClick={() => onChange(pairs.filter((each) => each.key !== pair.key))} />
        </div>
      ))}
      {pairs.some((pair) => pair.secret) && <p className="help">{words.secretHelp}</p>}
      <Button small icon="plus" onClick={() => onChange([...pairs, newPair()])}>{words.addPair}</Button>
    </fieldset>
  );
}
