"use client";

import { AppShell } from "@/components/AppShell";
import { BottomPanel } from "@/components/BottomPanel";
import { Canvas } from "@/components/canvas/Canvas";
import { DrawingToolbar } from "@/components/DrawingToolbar";
import { TimeframeSelector } from "@/components/TimeframeSelector";
import { PlaygroundControls } from "@/components/playground/PlaygroundControls";
import { useStore } from "@/store/useStore";
import { usePlaygroundReplay } from "@/hooks/usePlaygroundReplay";

/**
 * Canvas page — the main trading workspace. Lives at "/".
 *
 * Wraps its content in AppShell so the LeftSidebar (nav + conversations)
 * and RightSidebar (chat) render the same as every other route.
 * Canvas-specific surfaces — TimeframeSelector, the chart canvas itself,
 * DrawingToolbar, BottomPanel — only exist here.
 */
export default function Home() {
  const appMode = useStore((s) => s.appMode);

  // Drive the replay loop (playground mode only)
  usePlaygroundReplay();

  return (
    <AppShell>
      {/* Timeframe selector */}
      <TimeframeSelector />

      {/* Playground replay controls (playground mode only) */}
      {appMode === "playground" && <PlaygroundControls />}

      {/* Main content area: DrawingToolbar + Canvas.
          The Canvas hosts N floating ChartWindows — each with its own
          dataset, draggable title bar, resizable corners, and an X
          button to close. */}
      <div className="flex flex-1 min-h-0">
        <DrawingToolbar />
        <div className="flex-1 min-h-0">
          <Canvas />
        </div>
      </div>

      {/* Bottom Panel — tabs contributed by active skills */}
      <BottomPanel />
    </AppShell>
  );
}
