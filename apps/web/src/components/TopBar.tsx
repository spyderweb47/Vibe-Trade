"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useStore } from "@/store/useStore";

interface TopBarProps {
  onToggleSidebar?: () => void;
  sidebarCollapsed?: boolean;
}

// GitHub repo metadata — clicking the badge opens the repo in a new tab.
// The star count is fetched once per hour and cached in localStorage so we
// don't hammer GitHub's unauthenticated API rate limit (60 requests/hour).
const GITHUB_REPO = "spyderweb47/Vibe-Trade";
const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
const STAR_CACHE_KEY = "vibe-trade.github-stars.v1";
const STAR_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

function useGitHubStars(): number | null {
  const [stars, setStars] = useState<number | null>(null);

  useEffect(() => {
    // Try cache first
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem(STAR_CACHE_KEY) : null;
      if (raw) {
        const cached = JSON.parse(raw) as { count: number; ts: number };
        if (cached && typeof cached.count === "number" && Date.now() - cached.ts < STAR_CACHE_TTL_MS) {
          setStars(cached.count);
          return;
        }
      }
    } catch {
      // ignore parse errors
    }

    // Cache miss or stale — fetch from GitHub
    fetch(`https://api.github.com/repos/${GITHUB_REPO}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        const count = typeof data.stargazers_count === "number" ? data.stargazers_count : 0;
        setStars(count);
        try {
          window.localStorage.setItem(STAR_CACHE_KEY, JSON.stringify({ count, ts: Date.now() }));
        } catch {
          // quota exceeded — not critical
        }
      })
      .catch(() => {
        // Network errors are not critical — just hide the count
      });
  }, []);

  return stars;
}

// Top-level navigation — Bloomberg function-button style. Active
// route gets the amber bar underneath. Each entry points to a route
// created as a separate Next.js App Router page at apps/web/src/app/.
const NAV_ITEMS: Array<{ href: string; label: string; mnemonic: string }> = [
  { href: "/dashboard", label: "Dashboard", mnemonic: "DASH" },
  { href: "/",          label: "Canvas",    mnemonic: "CNVS" },
  { href: "/news",      label: "News",      mnemonic: "NEWS" },
];

export function TopBar({ onToggleSidebar, sidebarCollapsed }: TopBarProps) {
  const darkMode = useStore((s) => s.darkMode);
  const toggleDarkMode = useStore((s) => s.toggleDarkMode);
  const activeConversationId = useStore((s) => s.activeConversationId);
  const conversations = useStore((s) => s.conversations);
  const activeConversation = conversations.find((c) => c.id === activeConversationId);
  const stars = useGitHubStars();
  const pathname = usePathname();

  // Bloomberg Terminal top strip — amber "VIBE TRADE" mnemonic on the
  // left (the terminal's brand chrome position), session title in the
  // middle, right cluster keeps GitHub + darkMode + sidebar controls
  // but compressed to 24px row height and monospace uppercase labels.
  return (
    <div
      className="flex items-center gap-2 border-b px-2 h-7 shrink-0 font-mono uppercase tracking-wider"
      style={{ borderColor: "var(--border)", background: "var(--surface-2)", fontSize: "10px" }}
    >
      {/* Brand mnemonic — Bloomberg's amber chrome cue */}
      <span className="shrink-0 font-bold" style={{ color: "var(--accent)" }}>
        VIBE TRADE
      </span>
      <span className="shrink-0" style={{ color: "var(--text-muted)" }}>·</span>

      {/* Page nav — Bloomberg function-button style. Active route gets
          an amber underline; others are text-tertiary and brighten on
          hover. Exact-match for "/" to avoid both "/" and "/news"
          lighting up simultaneously. */}
      <nav className="flex items-center shrink-0">
        {NAV_ITEMS.map((item) => {
          const isActive = item.href === "/"
            ? pathname === "/"
            : pathname === item.href || pathname?.startsWith(item.href + "/");
          return (
            <Link
              key={item.href}
              href={item.href}
              className="flex items-center gap-1 px-2 h-7 font-semibold transition-colors"
              style={{
                color: isActive ? "var(--accent)" : "var(--text-tertiary)",
                borderBottom: isActive ? "2px solid var(--accent)" : "2px solid transparent",
                fontSize: "10px",
              }}
              title={`Go to ${item.label}`}
            >
              <span>{item.mnemonic}</span>
              <span style={{ color: isActive ? "var(--accent)" : "var(--text-muted)", fontSize: "8px" }}>
                &lt;GO&gt;
              </span>
            </Link>
          );
        })}
      </nav>

      <span className="shrink-0" style={{ color: "var(--text-muted)" }}>·</span>

      {/* Active session title */}
      <div className="flex items-center gap-2 shrink-0 min-w-0">
        <span
          className="truncate max-w-[320px]"
          style={{ color: "var(--text-secondary)" }}
          title={activeConversation?.title || "New chat"}
        >
          {activeConversation?.title || "New session"}
        </span>
      </div>

      <div className="flex-1 min-w-0" />

      {/* Right cluster */}
      <div className="flex items-center gap-0 shrink-0">
        {/* GitHub star badge */}
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 px-2 h-5 font-semibold transition-colors hover:bg-[var(--surface-3)]"
          style={{
            color: "var(--text-secondary)",
            borderLeft: "1px solid var(--border)",
            borderRight: "1px solid var(--border)",
            fontSize: "9px",
          }}
          title={`${GITHUB_REPO} on GitHub`}
        >
          <svg className="h-3 w-3 shrink-0" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.305-5.467-1.334-5.467-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
          </svg>
          <span style={{ color: "var(--accent)" }}>
            ★ {stars !== null ? stars.toLocaleString() : "—"}
          </span>
        </a>

        {/* Dark/Light mode toggle — kept for muscle memory; visually a
            no-op now since both themes use the same Bloomberg palette */}
        <button
          onClick={toggleDarkMode}
          className="flex h-5 w-6 items-center justify-center transition-colors hover:bg-[var(--surface-3)]"
          style={{
            color: "var(--text-tertiary)",
            borderRight: "1px solid var(--border)",
          }}
          title={darkMode ? "Light mode" : "Dark mode"}
        >
          {darkMode ? (
            <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <circle cx="12" cy="12" r="5" />
              <path d="M12 1v2m0 18v2M4.22 4.22l1.42 1.42m12.73 12.73l1.42 1.42M1 12h2m18 0h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
            </svg>
          ) : (
            <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" />
            </svg>
          )}
        </button>

        {/* Sidebar toggle */}
        {onToggleSidebar && (
          <button
            onClick={onToggleSidebar}
            className="flex h-5 w-6 items-center justify-center transition-colors hover:bg-[var(--surface-3)]"
            style={{ color: sidebarCollapsed ? "var(--text-tertiary)" : "var(--accent)" }}
            title={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
          >
            <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <rect x="3" y="4" width="18" height="16" />
              <line x1="15" y1="4" x2="15" y2="20" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
