import { Trash2Icon } from "lucide-react";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * What can be done to a folder project from the sidebar (#72): Remove project…, which asks first.
 * Also the items of the menu a right click on the project's name opens.
 */
export function ProjectMenuItems({ onRemove }: { onRemove: () => void }) {
  const { t } = useTranslation();

  return (
    <DropdownMenuItem variant="destructive" onChoose={onRemove}>
      <Trash2Icon aria-hidden strokeWidth={1.5} />
      {t("projects.remove.action")}
    </DropdownMenuItem>
  );
}

/** The menu of a folder project, opened from the … button on its name in the sidebar. */
export function ProjectActionsMenu({
  onRemove,
  children,
}: {
  onRemove: () => void;
  children: ReactElement;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={children} />
      <DropdownMenuContent align="end" className="min-w-48">
        <ProjectMenuItems onRemove={onRemove} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
