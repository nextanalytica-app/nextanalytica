import { toast } from "../../../ui/kit.tsx";

/**
 * Puts text on the clipboard for a `Pill`: it resolves when copied (the pill shows its word) and rejects when not
 * (a toast says so, the pill shows nothing). The clipboard is claimed during the click, as browsers require, and
 * filled when text still being made arrives (`copyLater` in the kit does the same, with a toast instead of a word).
 */
export async function copyText(text: string | Promise<string>): Promise<void> {
  const t = Promise.resolve(text);
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write)
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": t.then(s => new Blob([s], { type: "text/plain" })) })]);
    else await navigator.clipboard.writeText(await t);
  } catch (e) { toast("Couldn't copy. Try again."); throw e; }
}
