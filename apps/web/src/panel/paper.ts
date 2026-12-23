/** The paper of the country the browser is set to. */
export const paperFor = (language: string): "a4" | "letter" => (["US", "CA"].includes(new Intl.Locale(language).region ?? "") ? "letter" : "a4");
