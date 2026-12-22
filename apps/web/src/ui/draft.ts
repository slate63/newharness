import { useState } from "react";

/** What is being written over a saved value. It follows the saved one when that changes elsewhere, unless the person has begun to change it. `read` gives what would be saved, for a draft that can be written in more than one way. */
export function useDraft<T>(saved: T, read: (draft: T) => T = (draft) => draft): [T, (next: T | ((previous: T) => T)) => void] {
  const [draft, setDraft] = useState(saved);
  const [known, setKnown] = useState(saved);
  if (!same(saved, known)) {
    setKnown(saved);
    if (same(read(draft), read(known))) setDraft(saved);
  }
  return [draft, setDraft];
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
