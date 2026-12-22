import "./zod-config.ts";
import "./styles/base.css";
import "./styles/controls.css";
import "./styles/shell.css";
import "./styles/markdown.css";
import "./styles/conversation.css";
import "./styles/panel.css";
import "./styles/connectors.css";
import "./styles/agent.css";
import "./styles/settings.css";
import "./styles/appearance.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, Guard } from "./app.tsx";
import { startInterface } from "./state/start.ts";

startInterface();
const root = document.getElementById("root");
if (root) createRoot(root).render(<StrictMode><Guard><App /></Guard></StrictMode>);
