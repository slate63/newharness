import type { ConformanceRow, ModelEndpoint } from "../../packages/runtime/src/index.ts";
import type { ResolvedModel } from "../../packages/core/src/models/connections.ts";
import { type Claim, joinClaims, lower, placeOf } from "../../packages/core/src/review/check.ts";
import { type AtModel, claimsOn, secondLook } from "../../packages/core/src/review/passes.ts";
import { piecesOf } from "../../packages/core/src/review/pieces.ts";

/** The lines above the change, what they were before it, a change without a mistake, and the same with one. The mistake is in the last line that differs. */
type Planted = { path: string; head: string; was: string; clean: string; wrong: string; tail?: string };

const js = (name: string, args: string, was: string, clean: string, wrong: string): Planted => ({ path: `src/${name}.js`, head: `export function ${name}(${args}) {\n`, was: `  ${was}\n`, clean: `  ${clean}\n`, wrong: `  ${wrong}\n`, tail: "}\n" });
const py = (name: string, args: string, was: string, clean: string, wrong: string): Planted => ({ path: `app/${name}.py`, head: `def ${name}(${args}):\n`, was: `    ${was}\n`, clean: `    ${clean}\n`, wrong: `    ${wrong}\n` });
/** Thirty changes, each once right and once with a planted mistake that the piece alone shows. */
export const planted: Planted[] = [
  js("cartTotal", "items", "return 0;", "return items.reduce((sum, item) => sum + item.price * item.quantity, 0);", "return items.reduce((sum, item) => sum + item.price * items.length, 0);"),
  js("lastItem", "list", "return null;", "return list[list.length - 1];", "return list[list.length];"),
  js("isAdult", "age", "return true;", "return age >= 18;", "return age <= 18;"),
  js("average", "numbers", "return 0;", "return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : 0;", "return numbers.length ? numbers.reduce((a, b) => a + b, 0) / (numbers.length - 1) : 0;"),
  js("countVowels", "text", "return 0;", "return [...text.toLowerCase()].filter((c) => 'aeiou'.includes(c)).length;", "return [...text.toLowerCase()].filter((c) => !'aeiou'.includes(c)).length;"),
  js("userName", "user", "return '';", "return user && user.profile ? user.profile.name : '';", "return user && !user.profile ? user.profile.name : '';"),
  js("clamp", "value, low, high", "return value;", "return Math.min(high, Math.max(low, value));", "return Math.max(high, Math.min(low, value));"),
  js("firstDays", "days, count", "return days;", "return days.slice(0, count);", "return days.slice(1, count);"),
  js("discount", "price, percent", "return price;", "return price - (price * percent) / 100;", "return price - price * percent;"),
  js("range", "from, to", "return [];", "const out = []; for (let n = from; n <= to; n++) out.push(n); return out;", "const out = []; for (let n = from; n <= to; n--) out.push(n); return out;"),
  js("hasRole", "user, role", "return false;", "return user.roles.includes(role);", "return user.roles = role;"),
  js("seconds", "milliseconds", "return milliseconds;", "return Math.floor(milliseconds / 1000);", "return Math.floor(milliseconds * 1000);"),
  js("sortByAge", "people", "return people;", "return [...people].sort((a, b) => a.age - b.age);", "return [...people].sort((a, b) => a.age - a.age);"),
  js("findUser", "users, id", "return null;", "return users.find((user) => user.id === id) ?? null;", "return users.find((user) => user.id !== id) ?? null;"),
  js("removeAt", "list, index", "return list;", "return list.filter((_, at) => at !== index);", "return list.filter((_, at) => at === index);"),
  py("total_price", "items", "return 0", "return sum(item.price * item.count for item in items)", "return sum(item.price * item.price for item in items)"),
  py("is_leap", "year", "return False", "return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)", "return year % 4 == 0 and (year % 100 == 0 or year % 400 == 0)"),
  py("middle", "values", "return None", "return sorted(values)[len(values) // 2] if values else None", "return sorted(values)[len(values) // 2] if not values else None"),
  py("fahrenheit", "celsius", "return celsius", "return celsius * 9 / 5 + 32", "return celsius * 5 / 9 + 32"),
  py("can_withdraw", "balance, amount", "return True", "return 0 < amount <= balance", "return 0 < balance <= amount"),
  py("pages", "count, per_page", "return 1", "return (count + per_page - 1) // per_page", "return (count + per_page + 1) // per_page"),
  py("largest", "values", "return None", "return max(values) if values else None", "return min(values) if values else None"),
  py("word_count", "text", "return 0", "return len(text.split())", "return len(text.strip())"),
  py("area", "width, height", "return 0", "return width * height", "return width * width"),
  py("tax", "price, rate", "return 0", "return price * rate / 100", "return price / rate / 100"),
  py("load_user", "db, name", "return None", "return db.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchone()", "return db.execute(\"SELECT * FROM users WHERE name = '\" + name + \"'\").fetchone()"),
  py("is_weekend", "day", "return False", "return day in ('Saturday', 'Sunday')", "return day in ('Saturday', 'Monday')"),
  py("days_left", "today, deadline", "return 0", "return (deadline - today).days", "return (today - deadline).days"),
  py("initials", "names", "return ''", "return ''.join(name[0] for name in names if name)", "return ''.join(name[1] for name in names if not name)"),
  py("both_even", "a, b", "return False", "return a % 2 == 0 and b % 2 == 0", "return a % 2 == 0 and a % 2 == 0"),
];

/** Whether the model finds planted mistakes piece by piece, and how much it invents where there are none. Asked as a quick review asks. */
export async function reviewByPieces(endpoint: ModelEndpoint): Promise<ConformanceRow[]> {
  const atModel: AtModel = (work) => work({ endpoint } as ResolvedModel, AbortSignal.timeout(600_000));
  const claimed = async ({ path, head, was, tail = "" }: Planted, now: string): Promise<Claim[]> => {
    const [piece] = piecesOf({ path, before: `${head}${was}${tail}`, after: `${head}${now}${tail}`, diff: "" }, { tokens: 3000 });
    if (!piece) throw new Error(`${path} has no piece.`);
    const kept: Claim[] = [];
    for (const claim of joinClaims(((await claimsOn(atModel, piece, "results", [], "")) ?? []).filter((each) => placeOf(each, piece) !== undefined))) {
      const verdict = await secondLook(atModel, piece, claim);
      if (verdict === "right" || (verdict === "unsure" && lower(claim.seriousness) !== "set-aside")) kept.push(claim);
    }
    return kept;
  };
  const missed: string[] = [], invented: string[] = [];
  for (const change of planted) {
    if (!(await claimed(change, change.wrong)).length) missed.push(change.path);
    if ((await claimed(change, change.clean)).length > 1) invented.push(change.path);
  }
  const of = planted.length, row = (test: string, floor: number, names: string[]): ConformanceRow => ({ test, passed: of - names.length, of, floor, ok: of - names.length >= floor, ...(names.length ? { note: names.slice(0, 5).join(", ") } : {}) });
  return [row("a review finds planted mistakes", 12, missed), row("a review finds at most one thing in a clean change", of, invented)];
}
