"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { LeftSidebar } from "@/components/LeftSidebar";
import { RightSidebar } from "@/components/RightSidebar";
import { useStore } from "@/store/useStore";

/**
 * AppShell — shared layout chrome for every top-level route.
 *
 * Structure:
 *   ┌──────────┬───────────────────────────┬──────────┐
 *   │          │                           │          │
 *   │  LEFT    │         {children}        │  RIGHT   │
 *   │ SIDEBAR  │   (route-specific area)   │ SIDEBAR  │
 *   │          │                           │          │
 *   └──────────┴───────────────────────────┴──────────┘
 *
 * - LeftSidebar carries primary navigation (Dashboard / Canvas / News)
 *   PLUS conversations list + dark-mode toggle.
 * - RightSidebar is the chat panel — same on every route so the user
 *   can ask the AI anything from any page.
 * - TopBar removed entirely — the sidebars are the chrome.
 *
 * Hydration of skills + conversations happens ONCE here, so every page
 * gets it for free. Each page just renders its own center content.
 */

interface AppShellProps {
  children: React.ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const loadSkills = useStore((s) => s.loadSkills);
  const skillsLoaded = useStore((s) => s.skillsLoaded);
  const hydrateConversations = useStore((s) => s.hydrateConversations);
  const conversations = useStore((s) => s.conversations);

  // Sidebar widths + collapsed state
  const rootRef = useRef<HTMLDivElement>(null);
  const [sidebarWidth, setSidebarWidth] = useState(320);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [leftSidebarWidth, setLeftSidebarWidth] = useState(240);
  const [leftSidebarCollapsed, setLeftSidebarCollapsed] = useState(false);
  const [isNarrow, setIsNarrow] = useState(false);
  const sidebarDrag = useRef({ active: false, startX: 0, startW: 0 });
  const leftSidebarDrag = useRef({ active: false, startX: 0, startW: 0 });

  // Load skill catalog + hydrate conversations on first mount. These
  // are idempotent — if the user navigates between pages we still
  // only run once because the store tracks skillsLoaded.
  useEffect(() => {
    if (!skillsLoaded) loadSkills();
  }, [skillsLoaded, loadSkills]);

  useEffect(() => {
    if (conversations.length === 0) hydrateConversations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Responsive: collapse right sidebar on narrow screens
  useEffect(() => {
    const checkWidth = () => {
      const w = window.innerWidth;
      const narrow = w < 900;
      setIsNarrow(narrow);
      if (narrow && !sidebarCollapsed) setSidebarCollapsed(true);
    };
    checkWidth();
    window.addEventListener("resize", checkWidth);
    return () => window.removeEventListener("resize", checkWidth);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onSidebarResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    sidebarDrag.current = { active: true, startX: e.clientX, startW: sidebarWidth };
    const onMove = (ev: MouseEvent) => {
      if (!sidebarDrag.current.active) return;
      const dx = sidebarDrag.current.startX - ev.clientX;
      const newW = Math.max(240, Math.min(600, sidebarDrag.current.startW + dx));
      setSidebarWidth(newW);
      window.dispatchEvent(new Event("resize"));
    };
    const onUp = () => {
      sidebarDrag.current.active = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [sidebarWidth]);

  const onLeftSidebarResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    leftSidebarDrag.current = { active: true, startX: e.clientX, startW: leftSidebarWidth };
    const onMove = (ev: MouseEvent) => {
      if (!leftSidebarDrag.current.active) return;
      const dx = ev.clientX - leftSidebarDrag.current.startX;
      const newW = Math.max(180, Math.min(420, leftSidebarDrag.current.startW + dx));
      setLeftSidebarWidth(newW);
      window.dispatchEvent(new Event("resize"));
    };
    const onUp = () => {
      leftSidebarDrag.current.active = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [leftSidebarWidth]);

  // Prevent browser from scrolling the overflow-hidden container
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    el.scrollTop = 0;
    el.scrollLeft = 0;
    const handler = () => { el.scrollTop = 0; el.scrollLeft = 0; };
    el.addEventListener("scroll", handler);
    return () => el.removeEventListener("scroll", handler);
  }, []);

  const toggleRightSidebar = () => {
    setSidebarCollapsed((v) => !v);
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  };

  return (
    <div ref={rootRef} className="flex h-screen overflow-hidden relative" style={{ background: "var(--bg)" }}>
      {/* Left Sidebar — navigation + conversations */}
      <div
        className="flex shrink-0 transition-[width] duration-200 ease-out"
        style={{
          width: leftSidebarCollapsed ? 44 : leftSidebarWidth,
          borderRight: leftSidebarCollapsed ? "1px solid var(--border)" : "none",
        }}
      >
        <div className="flex-1 min-w-0 overflow-hidden">
          <LeftSidebar
            collapsed={leftSidebarCollapsed}
            onToggle={() => setLeftSidebarCollapsed(!leftSidebarCollapsed)}
          />
        </div>
        {!leftSidebarCollapsed && (
          <div
            onMouseDown={onLeftSidebarResizeStart}
            className="w-1 cursor-ew-resize hover:bg-[var(--accent)] transition-colors shrink-0"
            style={{ borderRight: "1px solid var(--border)" }}
          />
        )}
      </div>

      {/* Center content — route-specific */}
      <div className="flex flex-1 flex-col min-w-0">
        {children}
      </div>

      {/* Backdrop for right-sidebar overlay on narrow screens */}
      {isNarrow && !sidebarCollapsed && (
        <div
          onClick={toggleRightSidebar}
          className="absolute inset-0 z-30 transition-opacity"
          style={{ background: "rgba(0,0,0,0.5)" }}
        />
      )}

      {/* Right Sidebar — chat, same on every route */}
      <div
        className={`flex shrink-0 transition-[width] duration-200 ease-out ${
          isNarrow ? "absolute right-0 top-0 h-full z-40 shadow-2xl" : ""
        }`}
        style={{
          width: sidebarCollapsed ? 0 : sidebarWidth,
          background: "var(--surface)",
          borderLeft: sidebarCollapsed ? "none" : "1px solid var(--border)",
          overflow: sidebarCollapsed ? "hidden" : "visible",
        }}
      >
        {!sidebarCollapsed && (
          <>
            <div
              onMouseDown={onSidebarResizeStart}
              className="w-1 cursor-ew-resize hover:bg-[var(--accent)] transition-colors shrink-0"
            />
            <div className="flex-1 min-w-0 overflow-hidden">
              <RightSidebar />
            </div>
          </>
        )}
      </div>

      {/* Floating toggle for collapsed right sidebar */}
      {sidebarCollapsed && !isNarrow && (
        <button
          onClick={toggleRightSidebar}
          className="absolute top-2 right-2 z-20 flex h-7 w-7 items-center justify-center transition-colors hover:bg-[var(--surface-2)]"
          style={{
            background: "var(--surface)",
            color: "var(--accent)",
            border: "1px solid var(--border)",
          }}
          title="Show chat"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
    </div>
  );
}
