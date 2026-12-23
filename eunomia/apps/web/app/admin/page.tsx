import type { Metadata } from "next";
import { AdminPage } from "./AdminPage";

/** Staff only, so search engines are asked not to list it. */
export const metadata: Metadata = {
  title: "Staff panels",
  robots: { index: false, follow: false },
};

/** The staff page (E09, doc 23, section 3, item 9): see AdminPage.tsx. */
export default function Page() {
  return <AdminPage />;
}
