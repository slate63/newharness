import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
import { LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, type Extension, Prec, Transaction } from "@codemirror/state";
import { EditorView, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import type { TextChange } from "@newharness/documents";
import type { Mark } from "../code/marks.ts";
import { strings } from "../strings.ts";
import { languageFor } from "./languages.ts";
import { moved } from "./rebase.ts";
import type { EditorHandle, EditorEvents } from "./text-editor.tsx";

export type EditorLook = { language: string; label: string; describedBy: string; isReadOnly: boolean };
export type Editor = EditorHandle & { look: (look: EditorLook) => void; close: () => void };

/** What the editor's languages call a part, and the colour it has where code is only shown. A part inside another kind of part, such as a name of a type, falls back to that one. */
const kinds = new Map<string, Mark["kind"]>(Object.entries({
  keyword: "keyword self null modifier",
  string: "string regexp escape url link inserted monospace",
  number: "number bool atom literal color unit",
  name: "typeName className propertyName macroName namespace definition(variableName) function(variableName) standard(variableName)",
  tag: "tagName heading meta deleted",
  comment: "comment quote",
}).flatMap(([kind, names]) => names.split(" ").map((name) => [name, kind as Mark["kind"]] as const)));
const weights = new Map([["heading", "editor-strong"], ["strong", "editor-strong"], ["emphasis", "editor-emphasis"], ["strikethrough", "editor-struck"]]);

const colours: Parameters<typeof syntaxHighlighting>[0] = {
  style(tags) {
    const classes = tags.flatMap((tag) => {
      const names = tag.set.map(String);
      const kind = names.map((name) => kinds.get(name)).find(Boolean);
      return [kind && `code-${kind}`, names.map((name) => weights.get(name)).find(Boolean)];
    });
    return classes.filter(Boolean).join(" ") || null;
  },
};

/** Marks a change that did not come from the person at this editor. */
const fromElsewhere = Annotation.define<boolean>();

const isProse = (language: LanguageDescription | null): boolean => language === null || language.name === "Markdown";

async function support(language: LanguageDescription | null): Promise<Extension> {
  if (language?.name !== "Markdown") return (await language?.load()) ?? [];
  // The list's own entry knows neither tables nor the languages of the code inside.
  const { markdown, markdownLanguage } = await import("@codemirror/lang-markdown");
  return markdown({ base: markdownLanguage, codeLanguages: languages });
}

/** Line numbers that mark their lines while they are pressed, and then say which ones. */
function chosenNumbers(onLines: NonNullable<EditorEvents["onLines"]>): Extension {
  /** The place in the text where the press began. */
  let began: number | null = null;
  const mark = (view: EditorView, at: number): void => {
    const [first, last] = [view.state.doc.lineAt(Math.min(began ?? at, at)), view.state.doc.lineAt(Math.max(began ?? at, at))];
    view.dispatch({ selection: { anchor: first.from, head: last.to } });
  };
  return [EditorView.editorAttributes.of({ class: "editor-chosen-numbers" }), lineNumbers({
    domEventHandlers: {
      mousedown(view, { from }, event) {
        if ((event as MouseEvent).button !== 0) return false;
        began = from;
        mark(view, from);
        return true;
      },
      mousemove(view, { from }, event) {
        // Released somewhere else.
        if ((event as MouseEvent).buttons !== 1) began = null;
        if (began === null) return false;
        mark(view, from);
        return true;
      },
      // Not when the button is released: the click that follows would land in what opens then.
      click(view, { from }) {
        mark(view, from);
        began = null;
        const { main } = view.state.selection;
        onLines({ from: main.from, to: main.to });
        return true;
      },
    },
  })];
}

/** What a view needs to be an editor, and what can be done with it once it is there. A comparison makes its two views itself. */
export function prepare(first: EditorLook, events: EditorEvents): { extensions: Extension; open: (view: EditorView) => Editor } {
  const [appearance, grammar] = [new Compartment(), new Compartment()];
  /** Whether Tab moves the text. Until the person has typed it goes on to the next control, as everywhere. */
  let isTyping = false;
  let shown: LanguageDescription | null = null;
  let isClosed = false;

  const lookOf = ({ language, label, describedBy, isReadOnly }: EditorLook): Extension => {
    const prose = isProse(languageFor(language));
    return [
      EditorState.readOnly.of(isReadOnly),
      prose ? EditorView.lineWrapping : [],
      EditorView.contentAttributes.of({
        "aria-label": label, "aria-describedby": describedBy,
        ...(prose && { spellcheck: "true", autocorrect: "on", autocapitalize: "sentences" }),
        // The text can still be marked and copied, without a keyboard coming up on a phone.
        ...(isReadOnly && { inputmode: "none" }),
      }),
    ];
  };

  const extensions = [
    Prec.high(keymap.of([
      { key: "Escape", run: () => { isTyping = false; return false; } },
      { key: "Tab", run: (target) => isTyping && indentMore(target), shift: (target) => isTyping && indentLess(target) },
      { key: "Mod-s", run: () => events.onSave() },
    ])),
    appearance.of(lookOf(first)), grammar.of([]),
    EditorState.phrases.of(strings.items.editor.phrases),
    events.onLines ? chosenNumbers(events.onLines) : lineNumbers(), highlightSpecialChars(), history(), search({ top: true }), syntaxHighlighting(colours),
    keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    EditorView.updateListener.of((update) => {
      if (update.transactions.some((each) => each.isUserEvent("input"))) isTyping = true;
      if (update.docChanged && !update.transactions.some((each) => each.annotation(fromElsewhere))) {
        const changes: TextChange[] = [];
        update.changes.iterChanges((from, to, _from, _to, insert) => changes.push([from, to, insert.toString()]));
        events.onChange({ text: update.state.doc.toString(), changes });
      }
      if (update.selectionSet || update.docChanged) {
        const { from, to, empty } = update.state.selection.main;
        events.onSelect(empty ? null : { from, to });
      }
    }),
  ];

  const colourIn = (view: EditorView, name: string): void => {
    const language = languageFor(name);
    if (language === shown) return;
    shown = language;
    // Without its language a text is only less colourful.
    void support(language).catch(() => []).then((extension) => { if (!isClosed && shown === language) view.dispatch({ effects: grammar.reconfigure(extension) }); });
  };

  const open = (view: EditorView): Editor => {
    colourIn(view, first.language);
    return {
      text: () => view.state.doc.toString(),
      apply(changes) {
        const { anchor, head } = view.state.selection.main;
        view.dispatch({ changes: changes.map(([from, to, insert]) => ({ from, to, insert })), selection: { anchor: moved(anchor, changes), head: moved(head, changes) }, annotations: [fromElsewhere.of(true), Transaction.addToHistory.of(false)] });
      },
      reveal(line) {
        const at = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines)).from;
        view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
      },
      focus: () => view.focus(),
      look(look) {
        view.dispatch({ effects: appearance.reconfigure(lookOf(look)) });
        colourIn(view, look.language);
      },
      close() {
        isClosed = true;
        view.destroy();
      },
    };
  };
  return { extensions, open };
}

export function createEditor(parent: HTMLElement, text: string, look: EditorLook, events: EditorEvents): Editor {
  const { extensions, open } = prepare(look, events);
  return open(new EditorView({ parent, state: EditorState.create({ doc: text, extensions }) }));
}
