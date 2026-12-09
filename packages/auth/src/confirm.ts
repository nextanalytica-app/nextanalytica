/**
 * The page an email link lands on (security review 2026-11-29): it says what the link will do and does it only on its
 * button, a POST. A mail scanner that opens links spends nothing, and a link someone else sent can't sign this browser
 * in unnoticed. Plain HTML, no script; `text` is the caller's HTML, built with esc().
 */
export const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function confirmPage(o: { title: string; heading: string; text: string; form?: { button: string }; link?: { href: string; label: string } }): string {
  // no action: the form posts back to this page's own address, the link's, so its token is never in the page
  const form = o.form ? `<form method="post"><button>${esc(o.form.button)}</button></form>` : "";
  const link = o.link ? `<a class="btn" href="${esc(o.link.href)}">${esc(o.link.label)}</a>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(o.title)}</title><style>
body{margin:0;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1d1d1f;background:#fff;display:grid;place-items:center;min-height:100vh}
main{width:min(380px,100% - 32px)}h1{font-size:24px;font-weight:600;margin:0 0 8px}p{color:#6e6e73;margin:0 0 20px}b{color:#1d1d1f;font-weight:600}
button,.btn{display:inline-block;height:44px;line-height:44px;padding:0 22px;border-radius:22px;border:0;background:#1d1d1f;color:#fff;font:inherit;cursor:pointer;text-decoration:none}
</style></head><body><main><h1>${esc(o.heading)}</h1><p>${o.text}</p>${form}${link}</main></body></html>`;
}
