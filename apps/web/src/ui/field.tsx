import { useId, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { useServerBlock } from "./button.tsx";

type Common = { label: string; help?: ReactNode; problem?: string | null | undefined };

function Frame({ id, label, help, problem, children }: Common & { id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {help && <p className="help" id={`${id}-help`}>{help}</p>}
      {problem && <p className="problem" id={`${id}-problem`}>{problem}</p>}
    </div>
  );
}
const describe = (id: string, { help, problem }: Common) => ({
  id, "aria-invalid": problem ? true : undefined, "aria-describedby": [problem ? `${id}-problem` : "", help ? `${id}-help` : ""].filter(Boolean).join(" ") || undefined,
});

export function TextField({ label, help, problem, onChange, ...input }: Common & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> & { onChange: (value: string) => void }) {
  const id = useId();
  return (
    <Frame id={id} label={label} help={help} problem={problem}>
      <input {...input} data-autofocus={input.autoFocus || undefined} {...describe(id, { label, help, problem })} onChange={(event) => onChange(event.target.value)} />
    </Frame>
  );
}

export function TextArea({ label, help, problem, onChange, ...input }: Common & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange"> & { onChange: (value: string) => void }) {
  const id = useId();
  return (
    <Frame id={id} label={label} help={help} problem={problem}>
      <textarea {...input} {...describe(id, { label, help, problem })} onChange={(event) => onChange(event.target.value)} />
    </Frame>
  );
}

export function SelectField({ label, help, problem, onChange, children, ...input }: Common & Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange"> & { onChange: (value: string) => void }) {
  const id = useId();
  return (
    <Frame id={id} label={label} help={help} problem={problem}>
      <select {...input} {...describe(id, { label, help, problem })} onChange={(event) => onChange(event.target.value)}>{children}</select>
    </Frame>
  );
}

/** On or off. `onChange` may take a while; the switch waits for it and cannot be pressed twice. */
export function Switch({ label, help, checked, onChange, hideLabel = false, needsServer = true, blocked }: {
  label: string; help?: ReactNode; checked: boolean; onChange: (checked: boolean) => unknown; hideLabel?: boolean; needsServer?: boolean; blocked?: string | null;
}) {
  const id = useId();
  const away = useServerBlock();
  const [busy, setBusy] = useState(false);
  const reason = (needsServer ? away : null) ?? blocked ?? null;
  return (
    <div className="switch-row">
      <button
        type="button" role="switch" id={id} className="switch" aria-checked={checked} aria-label={hideLabel ? label : undefined} aria-labelledby={hideLabel ? undefined : `${id}-label`}
        aria-describedby={help ? `${id}-help` : undefined} aria-disabled={reason || busy ? true : undefined} title={reason ?? (hideLabel ? label : undefined)}
        onClick={() => {
          if (reason || busy) return;
          setBusy(true);
          void Promise.resolve(onChange(!checked)).finally(() => setBusy(false));
        }}
      ><span /></button>
      {!hideLabel && (
        <div>
          <label id={`${id}-label`} htmlFor={id}>{label}</label>
          {help && <p className="help" id={`${id}-help`}>{help}</p>}
        </div>
      )}
    </div>
  );
}
