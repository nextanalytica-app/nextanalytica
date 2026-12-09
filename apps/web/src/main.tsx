import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/app.css";
import "./styles/motion.css";
import "./styles/web.css";
import { App } from "./App.tsx";
import { countSignup } from "./lib/track.ts";

// the prerendered page's title (lib/site.ts) is for crawlers; the public screens set their own, the app's are plain
document.title = "nextanalytica";
countSignup();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
