import { z } from "zod";
import { answerOf, refusal, type SearchAdapter } from "./adapter.ts";

const service = "Brave";
/** A search that found nothing has no part for the web. */
const Answer = z.object({
  type: z.literal("search").optional(),
  web: z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), description: z.string().nullish() })) }).nullish(),
});
const Refused = z.object({ error: z.object({ code: z.enum(["SUBSCRIPTION_TOKEN_INVALID", "SUBSCRIPTION_NOT_FOUND"]) }) });

/** Brave refuses a search with a country or language that is not on its lists. */
const countries = new Set("ar au at be br ca cl dk fi fr de gr hk in id it jp kr my mx nl nz no cn pl pt ph ru sa za es se ch tw tr gb us".split(" "));
const languages = new Set("ar eu bn bg ca hr cs da nl en et fi fr gl de el gu he hi hu is it ja kn ko lv lt ms ml mr nb pl pa ro ru sr sk sl es sv ta te th tr uk vi".split(" "));
function languageOf(language: string, country: string): string | undefined {
  if (language === "pt") return country === "br" ? "pt-br" : "pt-pt";
  if (language === "zh") return country === "tw" || country === "hk" ? "zh-hant" : "zh-hans";
  if (language === "no") return "nb";
  return languages.has(language) ? language : undefined;
}

/** Whether it is the key that was refused. Brave says so with statuses that mean other things too. */
async function refusedKey(response: Response): Promise<boolean> {
  const text = await response.text();
  try { return Refused.safeParse(JSON.parse(text)).success; } catch { return false; }
}

export const brave: SearchAdapter = {
  id: "brave", keeps: false,
  host: () => "api.search.brave.com:443",
  search: async ({ query, count, country, language, key }, fetch, signal) => {
    const parameters = new URLSearchParams({ q: query, count: String(count) }), searchLanguage = languageOf(language, country);
    if (countries.has(country)) parameters.set("country", country.toUpperCase());
    if (searchLanguage) parameters.set("search_lang", searchLanguage);
    const response = await fetch(`https://api.search.brave.com/res/v1/web/search?${parameters}`, { headers: key ? { "x-subscription-token": key } : {}, signal });
    if (response.status === 422 || response.status === 404) {
      const aboutKey = await refusedKey(response) || !key;
      throw refusal(service, aboutKey ? new Response(null, { status: 401 }) : response, key);
    }
    const { web } = await answerOf(service, response, Answer, key);
    return (web?.results ?? []).map(({ title, url, description }) => ({ address: url, title, snippet: description ?? "", date: null }));
  },
};
