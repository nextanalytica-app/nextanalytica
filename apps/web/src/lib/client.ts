/** The app's one query client; lib code that must read what the app already knows (the install's config) uses it too. */
import { QueryClient } from "@tanstack/react-query";

export const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: true } } });
