/** The parts the Access window's pages share: the way back, a row of what needs you, and the agents' one mutation. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Ask } from "../../../lib/access-window.ts";
import { toast } from "../../../ui/kit.tsx";
import { Line } from "../../../ui/win.tsx";

export type Go = (w?: string) => void;
export const BACK = { label: "Access", to: "access" };

/**
 * A request or a stopped agent as a row (prototype `ask`): its title and when to answer, with the orange pin and value
 * when it's yours to answer. All requests and what waits on someone else are plain rows.
 */
export const AskRow = ({ a, go }: { a: Ask; go: Go }) => a.you
  ? <Line left={<i className="w-pin" aria-hidden="true" />} title={a.title} value={a.value} tone="stop" onClick={() => go(a.to)} />
  : <Line title={a.title} value={a.value} onClick={() => go(a.to)} />;

/**
 * An answer to an agent (allow, refuse, freeze, let go on, disconnect): the screen is read again after it, also when
 * it was refused (someone answered first, or the agent froze again), and the refusal is toasted.
 */
export function useAgentCall<A, R>(projectId: string, call: (a: A) => Promise<R>, done: (r: R, a: A) => void) {
  const qc = useQueryClient();
  const key = ["security", projectId];
  return useMutation({
    mutationFn: call,
    onSuccess: (r, a) => { void qc.invalidateQueries({ queryKey: key }); done(r, a); },
    onError: e => { void qc.invalidateQueries({ queryKey: key }); toast(e.message); },
  });
}
