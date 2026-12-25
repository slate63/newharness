/** What a computer of the person does and asks by itself. */
export const desktop = {
  asking: (computer: string) => `Asking on ${computer}`, since: (when: string) => `Waiting since: ${when}`, there: "Answer it there.",
  announce: (computer: string, title: string, canAnswer: boolean) => `Asking on ${computer}: ${title}${canAnswer ? "" : " Answer it there."}`,
} as const;
