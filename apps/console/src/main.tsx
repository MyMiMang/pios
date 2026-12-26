import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./style.css";
import "./styles/agent-workspace.css";
import "./styles/voice-control.css";

const preventUnhandledFileDrop = (e: DragEvent) => {
  if (e.dataTransfer?.types.includes("Files")) {
    e.preventDefault();
  }
};
window.addEventListener("dragover", preventUnhandledFileDrop);
window.addEventListener("drop", preventUnhandledFileDrop);

const container = document.getElementById("root");
if (container) createRoot(container).render(<App />);
