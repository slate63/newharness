import { z } from "zod";
import { UserError } from "../../errors.ts";
import { hostPort } from "../../models/connections.ts";
import { answerOf, type SearchAdapter } from "./adapter.ts";

/** What stands in a result depends on the search engine it came from. One without an address is left out later. */
const Answer = z.object({ results: z.array(z.object({ title: z.string().nullish(), url: z.string().nullish(), content: z.string().nullish(), publishedDate: z.string().nullish() })) });

export const searxng: SearchAdapter = {
  id: "searxng", keeps: true,
  host: ({ address }) => hostPort(new URL(address)),
  search: async ({ query, language, address }, fetch, signal) => {
    const response = await fetch(`${address}/search?${new URLSearchParams({ q: query, format: "json", language })}`, { signal });
    if (response.status === 403) {
      response.body?.cancel().catch(() => { /* It had ended already. */ });
      throw new UserError("unavailable", "This SearXNG does not give JSON. Add json to search.formats in its settings.yml.");
    }
    const { results } = await answerOf("SearXNG", response, Answer);
    return results.map(({ title, url, content, publishedDate }) => ({ address: url ?? "", title: title ?? "", snippet: content ?? "", date: /^\d{4}-\d\d-\d\d/.exec(publishedDate ?? "")?.[0] ?? null }));
  },
};
