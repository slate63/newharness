import { z } from "zod";
import { answerOf, type SearchAdapter } from "./adapter.ts";

const Answer = z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), content: z.string().nullish() })) });

/** Tavily wants countries by these names and refuses a search with any other. */
const countries = new Map(`
  af afghanistan, al albania, dz algeria, ad andorra, ao angola, ar argentina, am armenia, au australia, at austria, az azerbaijan, bs bahamas, bh bahrain,
  bd bangladesh, bb barbados, by belarus, be belgium, bz belize, bj benin, bt bhutan, bo bolivia, ba bosnia and herzegovina, bw botswana, br brazil, bn brunei,
  bg bulgaria, bf burkina faso, bi burundi, kh cambodia, cm cameroon, ca canada, cv cape verde, cf central african republic, td chad, cl chile, cn china, co colombia,
  km comoros, cg congo, cr costa rica, hr croatia, cu cuba, cy cyprus, cz czech republic, dk denmark, dj djibouti, do dominican republic, ec ecuador, eg egypt,
  sv el salvador, gq equatorial guinea, er eritrea, ee estonia, et ethiopia, fj fiji, fi finland, fr france, ga gabon, gm gambia, ge georgia, de germany,
  gh ghana, gr greece, gt guatemala, gn guinea, ht haiti, hn honduras, hu hungary, is iceland, in india, id indonesia, ir iran, iq iraq,
  ie ireland, il israel, it italy, jm jamaica, jp japan, jo jordan, kz kazakhstan, ke kenya, kw kuwait, kg kyrgyzstan, lv latvia, lb lebanon,
  ls lesotho, lr liberia, ly libya, li liechtenstein, lt lithuania, lu luxembourg, mg madagascar, mw malawi, my malaysia, mv maldives, ml mali, mt malta,
  mr mauritania, mu mauritius, mx mexico, md moldova, mc monaco, mn mongolia, me montenegro, ma morocco, mz mozambique, mm myanmar, na namibia, np nepal,
  nl netherlands, nz new zealand, ni nicaragua, ne niger, ng nigeria, kp north korea, mk north macedonia, no norway, om oman, pk pakistan, pa panama, pg papua new guinea,
  py paraguay, pe peru, ph philippines, pl poland, pt portugal, qa qatar, ro romania, ru russia, rw rwanda, sa saudi arabia, sn senegal, rs serbia,
  sg singapore, sk slovakia, si slovenia, so somalia, za south africa, kr south korea, ss south sudan, es spain, lk sri lanka, sd sudan, se sweden, ch switzerland,
  sy syria, tw taiwan, tj tajikistan, tz tanzania, th thailand, tg togo, tt trinidad and tobago, tn tunisia, tr turkey, tm turkmenistan, ug uganda, ua ukraine,
  ae united arab emirates, gb united kingdom, us united states, uy uruguay, uz uzbekistan, ve venezuela, vn vietnam, ye yemen, zm zambia, zw zimbabwe
`.trim().split(/,\s+/).map((entry) => [entry.slice(0, 2), entry.slice(3)]));

export const tavily: SearchAdapter = {
  id: "tavily", keeps: false,
  host: () => "api.tavily.com:443",
  search: async ({ query, count, country, key }, fetch, signal) => {
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST", signal,
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : { "x-tavily-access-mode": "keyless" }) },
      body: JSON.stringify({ query, max_results: count, search_depth: "basic", country: countries.get(country) }),
    });
    const { results } = await answerOf("Tavily", response, Answer, key);
    return results.map(({ title, url, content }) => ({ address: url, title, snippet: content ?? "", date: null }));
  },
};
