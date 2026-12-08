"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Compass,
  LayoutGrid,
  ShieldCheck,
  Zap,
} from "lucide-react";

const NAV = [
  { href: "/", label: "Portfolio", icon: LayoutGrid },
  { href: "/context", label: "Context", icon: ShieldCheck },
  { href: "/usage", label: "Usage", icon: Zap },
  { href: "/activity", label: "Activity", icon: Activity },
];

// Below md the rail stacks each icon over its label. The label was hidden
// there, leaving only the `title` tooltip, which touch screens do not show, so
// on a phone the icons alone had to tell Context from Usage.
const ITEM =
  "flex flex-col items-center justify-center gap-1 rounded-lg px-0.5 py-1.5 text-sm font-medium md:flex-row md:justify-start md:gap-2.5 md:px-3 md:py-2";
const LABEL = "max-w-full text-center text-[10px] leading-3 md:text-left md:text-sm md:leading-5";

/** `mode` is the data mode the site reads: the published file or the local store. */
export function Sidebar({ mode = "local" }: { mode?: "local" | "public" }) {
  const pathname = usePathname();

  // The rail is fixed to the viewport, so it scrolls when its items are taller
  // than the screen. Below md it hides the scrollbar: a scrollbar that takes
  // layout width would leave the labels too little of the 4rem rail.
  return (
    <aside className="fixed inset-y-0 left-0 z-20 flex w-16 flex-col items-stretch overflow-y-auto border-r border-line bg-surface-1/90 px-1 py-3 backdrop-blur-md max-md:[scrollbar-width:none] max-md:[&::-webkit-scrollbar]:hidden md:w-60 md:gap-0 md:bg-surface-1/70 md:px-0 md:py-0">
      <Link
        href="/"
        className="flex items-center justify-center gap-2.5 py-2 md:justify-start md:px-6 md:py-6"
        aria-label="Atlas home"
      >
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-text text-base">
          <Compass className="h-4.5 w-4.5 text-surface-1" strokeWidth={2.4} />
        </span>
        <span className="hidden font-display text-2xl font-semibold leading-none tracking-tight text-text md:inline">
          Atlas
        </span>
      </Link>

      <nav className="mt-1 flex flex-1 flex-col items-stretch gap-1 md:mt-0 md:gap-0.5 md:px-3">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              title={label}
              className={[
                `group relative ${ITEM} transition-all`,
                active
                  ? "bg-surface-2 text-text"
                  : "text-muted hover:bg-surface-2/60 hover:text-text",
              ].join(" ")}
            >
              {active && (
                <span className="absolute left-0 top-1/2 hidden h-5 w-[3px] -translate-y-1/2 rounded-full bg-clay md:block" />
              )}
              <Icon
                className={`h-4.5 w-4.5 shrink-0 transition-colors ${active ? "text-clay" : "text-faint group-hover:text-muted"}`}
                strokeWidth={2}
              />
              <span className={LABEL}>{label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="hidden px-6 py-5 text-[11px] leading-relaxed text-faint md:block">
        {mode === "public" ? (
          <a
            href="https://github.com/thebenignhacker/atlas"
            target="_blank"
            rel="noreferrer"
            className="hover:text-text"
          >
            public demo · built with Atlas
          </a>
        ) : (
          "local-first · your data stays here"
        )}
      </div>
    </aside>
  );
}
