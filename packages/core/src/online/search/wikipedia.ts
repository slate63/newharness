import { z } from "zod";
import { answerOf, type SearchAdapter } from "./adapter.ts";

const Answer = z.object({ pages: z.array(z.object({ key: z.string(), title: z.string(), excerpt: z.string().nullish() })) });

export const wikipedia: SearchAdapter = {
  id: "wikipedia", keeps: true,
  host: ({ language }) => `${language}.wikipedia.org:443`,
  search: async ({ query, count, language, version }, fetch, signal) => {
    const site = `https://${language}.wikipedia.org`;
    const response = await fetch(`${site}/w/rest.php/v1/search/page?${new URLSearchParams({ q: query, limit: String(count) })}`, {
      // Wikipedia limits programs that do not say who they are much sooner.
      headers: { "user-agent": `NewHarness/${version} (+https://github.com/slate63/newharness)` }, signal,
    });
    const { pages } = await answerOf("Wikipedia", response, Answer);
    return pages.map(({ key, title, excerpt }) => ({ address: `${site}/wiki/${encodeURI(key).replace(/[?#]/g, encodeURIComponent)}`, title, snippet: excerpt ?? "", date: null }));
  },
};
