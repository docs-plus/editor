/**
 * App focus for the derive queue's duty cycle (`app-focus.ts`): read after
 * the pending focus events, so a switch between two windows is no change,
 * and sent only when it changed.
 */
import { expect, test } from "bun:test";

import { createAppFocus } from "@/desktop/main/app-focus";

function setup(initial: boolean) {
  let focused = initial;
  const tasks: Array<() => void> = [];
  const sent: boolean[] = [];
  const appFocus = createAppFocus({
    isFocused: () => focused,
    broadcast: (value) => sent.push(value),
    defer: (task) => tasks.push(task),
  });
  const settle = () => {
    for (const task of tasks.splice(0)) task();
  };
  return {
    appFocus,
    sent,
    settle,
    set: (value: boolean) => {
      focused = value;
    },
  };
}

test("a switch between two windows sends nothing new", () => {
  const { appFocus, sent, settle } = setup(true);
  appFocus.changed();
  settle();
  expect(sent).toEqual([true]);
  // Blur of one window, then focus of the other, before the check runs.
  appFocus.changed();
  appFocus.changed();
  settle();
  expect(sent).toEqual([true]);
});

test("leaving the app and coming back sends false, then true", () => {
  const { appFocus, sent, settle, set } = setup(true);
  appFocus.changed();
  settle();
  set(false);
  appFocus.changed();
  settle();
  set(true);
  appFocus.changed();
  settle();
  expect(sent).toEqual([true, false, true]);
});
