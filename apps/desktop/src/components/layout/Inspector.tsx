import { useTranslation } from "react-i18next";

import { ChangesPane } from "@/features/changes/ChangesPane";

/**
 * Details of the open session: Changes, its project as Git sees it (ADR 0070); files and a
 * terminal later. Hidden by default. Its header lines up with the session view's.
 */
export function Inspector({
  hidden = false,
  onClose,
}: {
  hidden?: boolean;
  /** Closes it, for a button of its own while it covers the session view (#398). */
  onClose?: () => void;
}) {
  const { t } = useTranslation();

  return (
    <aside
      data-area="inspector"
      aria-label={t("regions.inspector")}
      hidden={hidden}
      className="flex h-full min-w-0 flex-col bg-sidebar text-sidebar-foreground"
    >
      <ChangesPane shown={!hidden} onClose={onClose} />
    </aside>
  );
}
