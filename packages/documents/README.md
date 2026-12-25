# Reading documents

Reads Markdown, sheets and slides, and changes them in small steps. The interface and the core share it, so both understand a document in the same way.

**Entry points**, all through `src/index.ts`

- `src/blocks.ts`: Markdown as blocks.
- `src/sheet.ts`, `src/formula.ts`, `src/excel-formula.ts`: sheets, their formulas, and the same formulas for Excel.
- `src/slides.ts`: slides.
- `src/changes.ts`: applies changes to a text.
- `src/file-name.ts`: a safe file name from a title.

**What it may not do**

- Use files, the network or a clock. The same input always gives the same result.
- Import anything but `marked` and its own files.
- Trust its input. The text comes from a model or from a file, and can be very long or odd on purpose.

More: [Architecture](../../docs/development/architecture.md#the-packages).
