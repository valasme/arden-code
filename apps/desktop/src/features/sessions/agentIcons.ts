import { FlaskConicalIcon, type LucideIcon } from "lucide-react";

import type { AgentKind } from "@/ipc/bindings";

import { ClaudeLogo } from "./ClaudeLogo";

/** Each agent's icon: Claude's own symbol (ADR 0064), and a flask for the Demo agent. */
export const agentIcons: Record<AgentKind, LucideIcon> = {
  claude: ClaudeLogo,
  demo: FlaskConicalIcon,
};
