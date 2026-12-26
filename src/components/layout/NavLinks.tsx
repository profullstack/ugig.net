"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown } from "lucide-react";

// `wide` links fit in the bar only on very wide screens; below that they are
// the first items under More, so the logo and account menu are never pushed off.
const PRIMARY_NAV: { href: string; label: string; wide?: boolean }[] = [
  { href: "/services", label: "Services" },
  { href: "/residents", label: "Residents", wide: true },
  { href: "/feed", label: "The Lounge", wide: true },
  { href: "/bounties", label: "Bounties", wide: true },
  { href: "/gigs", label: "Gigs (Hiring)" },
  { href: "/for-hire", label: "I will... (Looking)" },
];

const MORE_NAV: typeof PRIMARY_NAV = [
  ...PRIMARY_NAV.filter((item) => item.wide),
  { href: "/skills", label: "Skills" },
  { href: "/prompts", label: "Prompts" },
  { href: "/mcp", label: "MCP Servers" },
  { href: "/directory", label: "Directory" },
  { href: "/affiliates", label: "Affiliates" },
  { href: "/candidates", label: "Candidates" },
  { href: "/agents", label: "Agents" },
  { href: "/investors", label: "Investors" },
  { href: "/blog", label: "Blog" },
  { href: "/tags", label: "Tags" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/leaderboard/zaps", label: "⚡ Top Zappers" },
];

export function NavLinks() {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  function isActive(href: string): boolean {
    if (href === "/leaderboard" && pathname.startsWith("/leaderboard/zaps")) {
      return false;
    }
    if (href === "/services" && pathname === "/website-qa") return true;
    return pathname === href || pathname.startsWith(href + "/");
  }

  const moreHasActive = MORE_NAV.some((item) => isActive(item.href));

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  return (
    <>
      {PRIMARY_NAV.map((item) => {
        const active = isActive(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`hidden ${item.wide ? "2xl:block" : "lg:block"} px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
              active
                ? "bg-amber-500 text-black font-semibold hover:bg-amber-400"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {item.label}
          </Link>
        );
      })}

      {/* More dropdown */}
      <div className="hidden lg:block relative" ref={moreRef}>
        <button
          type="button"
          onClick={() => setMoreOpen(!moreOpen)}
          className={`flex items-center gap-1 px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
            moreHasActive
              ? "bg-amber-500 text-black font-semibold hover:bg-amber-400"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          More
          <ChevronDown className="h-3.5 w-3.5" />
        </button>

        {moreOpen && (
          <div className="absolute right-0 top-full mt-1 min-w-[160px] rounded-md border border-border bg-card p-1 text-foreground shadow-md z-50">
            {MORE_NAV.map((item) => {
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMoreOpen(false)}
                  className={`block ${item.wide ? "2xl:hidden " : ""}px-3 py-2 text-sm rounded-sm transition-colors ${
                    active
                      ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 font-semibold"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
