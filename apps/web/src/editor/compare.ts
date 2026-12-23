import { Chunk, MergeView } from "@codemirror/merge";
import { EditorState, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { prepare } from "./editor.ts";

export type Sides = { theirs: string; mine: string; language: string; labels: { theirs: string; mine: string; take: string }; describedBy: string };
export type Comparison = { /** Shows the next place where the texts differ, and begins anew after the last. */ next: () => void; close: () => void };

/** Two large texts with little in common would otherwise be compared for very long. */
const limits = { scanLimit: 500, timeout: 500 };

const mark = StateEffect.define<DecorationSet>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(before, { effects, changes }) {
    for (const effect of effects) if (effect.is(mark)) return effect.value;
    return before.map(changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});
const changedLine = Decoration.line({ class: "cm-changedLine" });
function marksIn(text: Text, places: readonly { from: number; to: number }[]): DecorationSet {
  const lines = [];
  for (const { from, to } of places) for (let at = from; at < to && at <= text.length; at = text.lineAt(at).to + 1) lines.push(changedLine.range(text.lineAt(at).from));
  return Decoration.set(lines);
}

/** Shows what the file holds now beside what the person wrote, which can be changed on. `isStacked` puts one below the other, where there is no room for two. */
export function createComparison(parent: HTMLElement, { theirs, mine, language, labels, describedBy }: Sides, isStacked: boolean, onChange: (text: string) => void): Comparison {
  const look = { language, describedBy };
  const theirSide = prepare({ ...look, label: labels.theirs, isReadOnly: true }, { onChange: () => undefined, onSelect: () => undefined, onSave: () => true });
  // The keys for saving do nothing here, because the person has to choose first.
  const mySide = prepare({ ...look, label: labels.mine, isReadOnly: false }, { onChange: ({ text }) => onChange(text), onSelect: () => undefined, onSave: () => true });
  const a = { doc: theirs, extensions: theirSide.extensions };
  const b = { doc: mine, extensions: mySide.extensions };

  let views: { a: EditorView; b: EditorView };
  let differences: () => readonly Chunk[];
  let end = (): void => undefined;
  if (isStacked) {
    let chunks: readonly Chunk[] = [];
    const compare = (): void => {
      const [one, other] = [views.a.state.doc, views.b.state.doc];
      chunks = Chunk.build(one, other, limits);
      views.a.dispatch({ effects: mark.of(marksIn(one, chunks.map(({ fromA, toA }) => ({ from: fromA, to: toA })))) });
      views.b.dispatch({ effects: mark.of(marksIn(other, chunks.map(({ fromB, toB }) => ({ from: fromB, to: toB })))) });
    };
    let soon: ReturnType<typeof setTimeout> | undefined;
    const again = EditorView.updateListener.of(({ docChanged }) => { if (!docChanged) return; clearTimeout(soon); soon = setTimeout(compare, 200); });
    const viewOf = (side: typeof a, name: string, label: string): EditorView => {
      const caption = document.createElement("p");
      caption.className = "conflict-name";
      caption.textContent = label;
      const place = document.createElement("div");
      place.className = "conflict-side";
      parent.append(caption, place);
      return new EditorView({ parent: place, state: EditorState.create({ doc: side.doc, extensions: [side.extensions, marks, again, EditorView.editorAttributes.of({ class: name })] }) });
    };
    views = { a: viewOf(a, "cm-merge-a", labels.theirs), b: viewOf(b, "cm-merge-b", labels.mine) };
    compare();
    differences = () => chunks;
    end = () => clearTimeout(soon);
  } else {
    const merge = new MergeView({ parent, a, b, diffConfig: limits, revertControls: "a-to-b", renderRevertControl: () => takeButton(labels.take) });
    views = merge;
    differences = () => merge.chunks;
    end = () => merge.destroy();
  }
  const editors = [theirSide.open(views.a), mySide.open(views.b)];

  return {
    next() {
      const { head } = views.b.state.selection.main;
      const all = differences();
      const chunk = all.find(({ fromB }) => fromB > head) ?? all[0];
      if (!chunk) return;
      for (const [view, from] of [[views.a, chunk.fromA], [views.b, chunk.fromB]] as const) {
        const at = Math.min(from, view.state.doc.length);
        view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
      }
    },
    close() {
      end();
      for (const editor of editors) editor.close();
      parent.replaceChildren();
    },
  };
}

/** The comparison listens only to a mouse that is pressed, so a key has to look like one. */
function takeButton(label: string): HTMLElement {
  const button = document.createElement("button");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.textContent = "→";
  button.addEventListener("click", ({ detail }) => { if (detail === 0) button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  return button;
}
