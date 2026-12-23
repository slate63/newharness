import { expect, it } from "vitest";
import { itemTold } from "./item-told.ts";

it("says in one line what the assistant was told of an item", () => {
  expect(itemTold("panel:k1:5", 'The user changed "Plan" (item k1) themselves; it is now version 5:\n--- Plan\n+"The user deleted "x""')).toBe("The assistant was told that you changed “Plan”.");
  expect(itemTold("panel-outside:k1:5", 'The user changed much of "Plan" (item k1). Read it.')).toBe("The assistant was told that you changed “Plan”.");
  expect(itemTold("panel-outside:k1:1", 'The user added "It\'s deleted" (item k1, document) to this conversation.')).toBe("The assistant was told that you added “It's deleted”.");
  expect(itemTold("panel-gone:k1:0", 'The user deleted "Plan" (item k1).')).toBe("The assistant was told that you deleted “Plan”.");
  expect(itemTold("panel:k1:2", '"The user added" (item k1) was changed on another branch of this conversation; it is now version 2.')).toBe("The assistant was told that “The user added” was changed on another branch.");
  // From before the notices named an item.
  expect(itemTold("panel", 'The user went back to version 1 of "Plan".')).toBeUndefined();
  expect(itemTold("mode", "x")).toBeUndefined();
});
