/**
 * Unsaved changes in a window (a skill's text, Write a skill, About the business, How it answers you): while any
 * editor holds some, the window's Back and Close don't leave (prototype: "no leaving while the save bar shows").
 */
let held = 0;

/** An editor has unsaved changes; call what it returns once they are saved, discarded or the editor goes. */
export function markUnsaved(): () => void {
  held++;
  let done = false;
  return () => { if (!done) { done = true; held--; } };
}

export const hasUnsaved = () => held > 0;
