import { z } from "zod";

/** What the files in `areas/` are made of. Each gives `<area>Methods`, `<area>Access`, `<area>Events` and the shapes of its own. */

export const id = z.string().min(1).max(64);
export const none = z.object({});
export const done = z.object({});

export type Method<P extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> = { params: P; result: R };
export const method = <P extends z.ZodType, R extends z.ZodType>(params: P, result: R): Method<P, R> => ({ params, result });

/** What a request made with an API key may do: `read` with any key, `change` only with one that may change things, `browser` with none. */
export type MethodAccess = "read" | "change" | "browser";
/** An access for every method of `M`. One left out is a type error. */
export type AccessOf<M> = Readonly<Record<keyof M, MethodAccess>>;
export const wrong: number = "text";
