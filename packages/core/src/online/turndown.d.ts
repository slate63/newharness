/** The parts used here of two libraries that come without types. */
declare module "turndown" {
  type Node = { nodeName: string; getAttribute(name: string): string | null };
  class TurndownService {
    constructor(options?: Record<string, string>);
    use(plugins: ((service: TurndownService) => void)[]): this;
    addRule(key: string, rule: { filter: string | string[]; replacement: (content: string, node: Node) => string }): this;
    escape(text: string): string;
    turndown(html: string): string;
  }
  export = TurndownService;
}
declare module "@joplin/turndown-plugin-gfm" {
  import type TurndownService from "turndown";
  export const tables: (service: TurndownService) => void;
  export const strikethrough: (service: TurndownService) => void;
}
