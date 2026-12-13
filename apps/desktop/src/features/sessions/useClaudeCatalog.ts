import { useQuery } from "@tanstack/react-query";

import type { Catalog } from "@/ipc/bindings";
import { claudeCatalogQuery } from "@/ipc/queries";

import { emptyCatalog } from "./claudeCatalog";
import { PLAYGROUND_ID } from "./sessionList";

const isEmpty = (catalog: Catalog | undefined) =>
  catalog === undefined || (catalog.commands.length === 0 && catalog.models.length === 0);

/**
 * Claude Code's slash commands and models in a project (ADR 0042), once it has said them there.
 * Until then, and in a project not trusted, where no Claude Code starts, the Playground's stand in.
 * Asked for only while the session is a Claude session: that is what starts the one that listens.
 */
export function useClaudeCatalog(enabled: boolean, projectId: string): Catalog {
  const own = useQuery({ ...claudeCatalogQuery(projectId), enabled }).data;
  const borrowed = isEmpty(own) && projectId !== PLAYGROUND_ID;
  const playground = useQuery({
    ...claudeCatalogQuery(PLAYGROUND_ID),
    enabled: enabled && borrowed,
  }).data;
  return (borrowed ? playground : own) ?? emptyCatalog;
}
