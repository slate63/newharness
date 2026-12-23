/** What is said in place of what cannot be read aloud. */
export const voice = {
  code: (lines: number) => (lines === 1 ? "Code, 1 line." : `Code, ${lines} lines.`), table: (rows: number) => (rows === 1 ? "Table with 1 row." : `Table with ${rows} rows.`),
  /** These three also stand inside a sentence. Alone they get the full stop of `sentence`. */
  link: "Link", formula: "Formula", picture: "Picture", sentence: (words: string) => `${words}.`,
} as const;
