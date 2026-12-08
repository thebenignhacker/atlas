import type { Metadata } from "next";
import { Geist, Geist_Mono, Fraunces } from "next/font/google";
import "./globals.css";
import { Sidebar } from "@/components/Sidebar";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });
// Editorial display face. Optical-size axis + a touch of contrast give Atlas a
// literary, magazine feel for headlines and oversized stat figures.
const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  axes: ["opsz", "SOFT", "WONK"],
});

export const metadata: Metadata = {
  // Each page names itself ("Activity · Atlas") so tabs and history entries can
  // be told apart. Next.js applies the template to the routes below this
  // layout, the not-found page included, but not to the page in this same
  // folder: app/page.tsx states its whole title itself.
  title: {
    template: "%s · Atlas",
    default: "Atlas: your build, at a glance",
  },
  description:
    "A local-first command center for builders shipping many projects with LLM coding tools.",
};

// Every route below this layout renders per request. The pages declare this
// themselves, and test/auth/dynamic-pages.test.ts holds them to it; this
// declaration reaches the /_not-found route, which Next composes from
// not-found.tsx and this layout with no page.tsx of its own. Every page reads
// the published file, public-snapshot.json, through lib/public-artefact.ts,
// whatever ATLAS_MODE holds, so the sidebar is the public one on every route.
export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${fraunces.variable} h-full antialiased`}
    >
      <body className="min-h-full">
        <div className="flex min-h-screen">
          <Sidebar mode="public" />
          <main className="flex-1 min-w-0 pl-16 md:pl-60">{children}</main>
        </div>
      </body>
    </html>
  );
}
