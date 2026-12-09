/** Server state: who is signed in, one project, its people. Changes write the answer back into the cache. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, pollEvery, type Keep, type Me, type People, type Project, type Pulse, type Role, type Knowledge, type SkillPage, type Skills, type SourceItem, type Sources, type WeeklyEmailState } from "./api.ts";
import type { SecurityView } from "./security.ts";
import { configRetry } from "./hosts.ts";
import { API_HOST, MCP_URL } from "./tag.ts";
import type { ConnectorsList } from "./tools.ts";
import { toast } from "../ui/kit.tsx";

export const useMe = () => useQuery<Me | null>({
  queryKey: ["me"],
  queryFn: () => api<Me>("/me").catch(e => { if (e instanceof ApiError && e.status === 401) return null; throw e; }),
  retry: false,
});

/**
 * A project; while its tag isn't found yet it asks again every 5 seconds, and every 10 while the setup checklist waits
 * for the agent, also in the background (people open their site or their agent in another window), so the page is
 * up to date when they come back.
 */
export const useProject = (id: string) => useQuery<Project, ApiError>({
  queryKey: ["project", id],
  queryFn: () => api<Project>(`/projects/${id}`),
  refetchInterval: q => pollEvery(q.state.data),
  refetchIntervalInBackground: true,
  retry: (n, e) => e.status >= 500 && n < 2,
});

/** Visitors now, visits today, events stored: once the tag is found, asked again every 15 seconds while the page is open. */
export const usePulse = (id: string, on: boolean) => useQuery<Pulse, ApiError>({
  queryKey: ["pulse", id],
  queryFn: () => api<Pulse>(`/projects/${id}/pulse`),
  enabled: on,
  refetchInterval: 15_000,
  retry: false,
});

export const usePeople = (id: string) => useQuery<People>({ queryKey: ["people", id], queryFn: () => api<People>(`/projects/${id}/people`) });

/** A change to a project that answers with the project: the cache takes the answer; errors become a toast. */
export function useProjectChange<A>(id: string, call: (a: A) => Promise<Project>, done?: (p: Project) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: call,
    onSuccess: p => { qc.setQueryData(["project", id], p); void qc.invalidateQueries({ queryKey: ["me"] }); done?.(p); },
    onError: e => toast(e.message),
  });
}

/** A change on Access: the people list is fetched again after it. */
export function usePeopleChange<A>(id: string, call: (a: A) => Promise<unknown>, done?: (a: A) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: call,
    onSuccess: (_r, a) => { void qc.invalidateQueries({ queryKey: ["people", id] }); void qc.invalidateQueries({ queryKey: ["project", id] }); void qc.invalidateQueries({ queryKey: ["me"] }); done?.(a); },
    onError: e => toast(e.message),
  });
}

/** One member's Skills window, and one skill's page. */
export const useSkills = (id: string) => useQuery<Skills>({ queryKey: ["skills", id], queryFn: () => api<Skills>(`/projects/${id}/skills`) });
export const useSkill = (id: string, skillId: string) => useQuery<SkillPage>({ queryKey: ["skills", id, skillId], queryFn: () => api<SkillPage>(`/projects/${id}/skills/${skillId}`) });

/** A change on Skills: the window and its pages are fetched again after it. */
export function useSkillChange<A, R = SkillPage>(id: string, call: (a: A) => Promise<R>, done?: (r: R, a: A) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: call,
    onSuccess: (r, a) => { void qc.invalidateQueries({ queryKey: ["skills", id] }); done?.(r, a); },
    onError: e => toast(e.message),
  });
}

/** Project knowledge; a change answers with the whole window, which goes straight into the cache. */
/** The weekly email: your own switch and language for this project. */
export const useWeeklyEmail = (id: string) => useQuery<WeeklyEmailState>({ queryKey: ["weekly-email", id], queryFn: () => api<WeeklyEmailState>(`/projects/${id}/weekly-email`) });
export function useWeeklyEmailChange(id: string, done?: (s: WeeklyEmailState) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { on?: boolean; lang?: "en" | "uk" }) => api<WeeklyEmailState>(`/projects/${id}/weekly-email`, { method: "PUT", body: b }),
    onSuccess: s => { qc.setQueryData(["weekly-email", id], s); done?.(s); },
    onError: e => toast(e.message),
  });
}
export const useKnowledge = (id: string) => useQuery<Knowledge>({ queryKey: ["knowledge", id], queryFn: () => api<Knowledge>(`/projects/${id}/knowledge`) });
export function useKnowledgeChange<A>(id: string, call: (a: A) => Promise<Knowledge>, done?: (k: Knowledge, a: A) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: call,
    onSuccess: (k, a) => { qc.setQueryData(["knowledge", id], k); done?.(k, a); },
    onError: e => toast(e.message),
  });
}

/** Sets the project's goal (any member); empty text clears it. Send back the goal's `by` so a typo fix keeps the date. The answer is the whole Knowledge window. */
export const useSetGoal = (id: string, done?: (k: Knowledge) => void) =>
  useKnowledgeChange(id, (g: { body: string; by: string | null }) => api<Knowledge>(`/projects/${id}/goal`, { method: "PUT", body: g }), done);

/**
 * Agents waiting for a yes, stopped agents and the steering rules (Access). For owners and admins it is asked again
 * every 30 seconds while a page shows it: a request lapses in 15 minutes, and the Settings row's dot says when one
 * waits. A member can't answer, so gets no dot and no polling.
 */
export const useSecurity = (id: string, role: Role) => useQuery<SecurityView>({ queryKey: ["security", id], queryFn: () => api<SecurityView>(`/projects/${id}/security`), refetchInterval: role === "member" ? false : 30_000 });

/** Refuses an agent's request for a yes: it ends, and the agent is told no and is not frozen. Owners and admins only. */
export function useRefuse(id: string, done?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (approvalId: string) => api<{ refused: true; projectId: string }>(`/approvals/${approvalId}/refuse`, { method: "POST", body: {} }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["security", id] }); done?.(); },
    onError: e => { void qc.invalidateQueries({ queryKey: ["security", id] }); toast(e.message); },
  });
}

/** What the server says is published (the tag package, the install wizard): unpublished install paths stay hidden. */
export type Config = { selfHosted?: boolean; tag?: string; mcp?: string; tagPackage: boolean; wizard: boolean; signIn?: ("google" | "github" | "microsoft")[]; regions?: ("eu" | "us")[]; hosts?: Partial<Record<"eu" | "us", string>>; site?: string; app?: string };
export const useConfig = () => useQuery<Config>({ queryKey: ["config"], queryFn: () => api("/config"), staleTime: Infinity, retry: configRetry(location.hostname) });

/** This install's own addresses; ours until /api/config answers (and if it never does). */
export function useInstall(): { selfHosted: boolean; tag: string; mcp: string } {
  const c = useConfig().data;
  return { selfHosted: !!c?.selfHosted, tag: c?.tag ?? API_HOST, mcp: c?.mcp ?? MCP_URL };
}

export const useKeep = (id: string) => useQuery<Keep>({ queryKey: ["keep", id], queryFn: () => api<Keep>(`/projects/${id}/keep`) });
export function useAskKeep(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (days: number) => api<Keep>(`/projects/${id}/keep`, { method: "PUT", body: { days } }),
    onSuccess: k => { qc.setQueryData(["keep", id], k); toast("Noted. We’ll tell you when a longer history is ready"); },
    onError: e => toast((e as Error).message),
  });
}

/** The Sources window; the Settings row and the window's caption read the same list. */
/** A source whose first sync hasn't finished: shown as syncing, and the list is read again every few seconds until it's done. */
export const syncing = (c: SourceItem["connected"]) => !!c && c.status === "connected" && !c.lastSync && !c.error;
export const useSources = (id: string) => useQuery<Sources>({ queryKey: ["sources", id], queryFn: () => api<Sources>(`/projects/${id}/sources`),
  refetchInterval: q => (q.state.data?.sources.some(x => syncing(x.connected)) ? 3000 : false) });
/** Connect asks the server for the vendor's sign-in and goes there; the vendor sends the person back to the source's page. */
export const useConnectSource = (id: string) => useMutation({
  mutationFn: (kind: string) => api<{ url: string }>(`/projects/${id}/sources/${kind}/connect`, { method: "POST", body: {} }),
  onSuccess: r => location.assign(r.url),
  onError: e => toast(e.message),
});
/** Connect with the person's own API key: the server checks it with the vendor, keeps it sealed, and syncs at once. */
export function useConnectKey(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, ...body }: { kind: string; key: string; url?: string; db?: string; shop?: string; client_id?: string }) => api<{ sourceId: string }>(`/projects/${id}/sources/${kind}/key`, { method: "POST", body }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["sources", id] }); toast("Connected. The first sync runs now."); },
    onError: e => toast(e.message),
  });
}
/** Which property a source reads: the server keeps the choice and syncs from it at once. */
export function useChooseSource(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { sourceId: string; pick: string }) => api<{ account: string }>(`/projects/${id}/sources/${a.sourceId}/choose`, { method: "POST", body: { id: a.pick } }),
    onSuccess: r => { void qc.invalidateQueries({ queryKey: ["sources", id] }); toast(`Reading ${r.account}. The first sync runs now.`); },
    onError: e => toast(e.message),
  });
}
/** Check again: the server syncs now; the list is read again once the sync has had time to run. */
export function useRecheckSource(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (sourceId: string) => {
      await api(`/projects/${id}/sources/${sourceId}/sync`, { method: "POST", body: {} });
      await new Promise(r => setTimeout(r, 8000));
      await qc.invalidateQueries({ queryKey: ["sources", id] });
    },
    onError: e => toast(e.message),
  });
}
/** Disconnect: the server deletes what we copied, so the list is fetched again. */
export function useDisconnectSource(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sourceId: string) => api<void>(`/projects/${id}/sources/${sourceId}`, { method: "DELETE" }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["sources", id] }); toast("Disconnected. What we copied from it is being deleted"); },
    onError: e => toast(e.message),
  });
}

/** The project's connectors: the catalogue, the connected ones, the team rule and what agents did through them. */
export const useConnectorsList = (p: Project) => useQuery<ConnectorsList>({ queryKey: ["connectors", p.id], queryFn: () => api<ConnectorsList>(`/projects/${p.id}/connectors`) });
