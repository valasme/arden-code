import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { PageHeader } from "./PageHeader";

/**
 * What a page that does not exist shows: a heading, which takes the focus as an error screen's
 * does, so a screen reader starts there and the keyboard goes on from it to the way home (#324).
 */
export function NotFound() {
  const { t } = useTranslation();

  return (
    <main className="flex flex-col items-start p-6 in-data-navigated:page-arrives">
      <PageHeader title={t("notFound.title")} description={t("notFound.message")} focusOnOpen />
      <Link to="/" className="text-sm underline underline-offset-4 hover:no-underline">
        {t("notFound.home")}
      </Link>
    </main>
  );
}
