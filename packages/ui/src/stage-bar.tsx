import type { HarnessView } from "@larkcode/rpc";
import type { Phase } from "@larkcode/schema";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { DockPanelId } from "./layout-presets.js";
import { type PlanView, useWorkspaceNav } from "./workspace-nav.js";

export type StageState = "done" | "current" | "todo";

/** One step of the session as the header shows it, and the panel that shows its work. */
export interface Stage {
  key: string;
  label: string;
  /** What a hover says: the chunk's title, or what the step is. */
  title: string;
  state: StageState;
  panel: DockPanelId;
  planView?: PlanView;
  /** Chunk steps are numbered dots; the others are words. */
  isChunk: boolean;
}

const BEFORE_LLD: ReadonlySet<Phase> = new Set(["INIT", "SPEC", "SPEC_REVIEW"]);
const LLD_PHASES: ReadonlySet<Phase> = new Set(["ANSWER_KEY", "PLAN", "PLAN_REVIEW"]);

/** Where the session is, as the steps of the header's stage bar: Request, HLD, LLD, each chunk, Done. */
export function stagesFor(harness: Pick<HarnessView, "phase" | "request" | "plan" | "chunkId">): Stage[] {
  const { phase, request, plan, chunkId } = harness;
  const hasRequest = Boolean(request?.trim());
  const isDone = phase === "DONE";
  const pastHld = !BEFORE_LLD.has(phase);
  const pastLld = pastHld && !LLD_PHASES.has(phase);
  const stages: Stage[] = [
    {
      key: "request",
      label: "Request",
      title: "What you asked for",
      state: hasRequest || pastHld ? "done" : "current",
      panel: "plan",
      planView: "hld",
      isChunk: false,
    },
    {
      key: "hld",
      label: "HLD",
      title: "The High Level Design",
      state: pastHld ? "done" : hasRequest ? "current" : "todo",
      panel: "plan",
      planView: "hld",
      isChunk: false,
    },
    {
      key: "lld",
      label: "LLD",
      title: "The Low Level Design and its chunks",
      state: pastLld ? "done" : pastHld ? "current" : "todo",
      panel: "plan",
      planView: "lld",
      isChunk: false,
    },
  ];
  const chunks = plan.chunks.filter((chunk) => chunk.status !== "superseded");
  chunks.forEach((chunk, i) => {
    const isFinished = chunk.status === "approved" || chunk.status === "partial" || chunk.status === "skipped";
    const isCurrent = pastLld && !isDone && chunk.id === chunkId;
    stages.push({
      key: `chunk-${chunk.id}`,
      label: String(i + 1),
      title: `Chunk ${i + 1} of ${chunks.length}: ${chunk.title}${chunk.status === "skipped" ? " (skipped)" : ""}`,
      state: isCurrent ? "current" : isFinished ? "done" : "todo",
      panel: isCurrent ? "changes" : "plan",
      planView: isCurrent ? undefined : "lld",
      isChunk: true,
    });
  });
  stages.push({
    key: "done",
    label: "Done",
    title: "Every chunk approved",
    state: isDone ? "current" : "todo",
    panel: "history",
    isChunk: false,
  });
  return stages;
}

/**
 * The session's steps across the header, so where you are and what's left reads at a glance. Clicking a step opens
 * the panel that shows it: the HLD or LLD in Plan, the chunk you're on in This chunk, the rest of the chunks in the LLD,
 * and History at the end.
 */
export function StageBar({ harness }: { harness: HarnessView }) {
  const nav = useWorkspaceNav();
  const stages = stagesFor(harness);
  const bar = useRef<HTMLElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const current = stages.find((stage) => stage.state === "current")?.key;
  const [more, setMore] = useState({ before: false, after: false });

  /** Whether steps are hidden past either edge, so the bar fades there. */
  const measure = useCallback(() => {
    const el = bar.current;
    if (!el) return;
    const before = el.scrollLeft > 1;
    const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((was) => (was.before === before && was.after === after ? was : { before, after }));
  }, []);

  useEffect(() => {
    if (current !== undefined) {
      // With many chunks the bar scrolls; keep the current step in view. jsdom has no scrollIntoView.
      list.current
        ?.querySelector(`[data-stage="${current}"]`)
        ?.scrollIntoView?.({ block: "nearest", inline: "center" });
    }
    measure();
  }, [current, measure]);

  useEffect(() => {
    window.addEventListener("resize", measure);
    // A mouse wheel scrolls up and down; turn that into scrolling along the bar, and keep the page still. React's
    // wheel handler is passive and can't stop the page, so this listens directly.
    const el = bar.current;
    const onWheel = (event: WheelEvent) => {
      if (!el || event.deltaY === 0 || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      if (el.scrollWidth <= el.clientWidth) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };
    el?.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("resize", measure);
      el?.removeEventListener("wheel", onWheel);
    };
  }, [measure]);

  return (
    <nav
      ref={bar}
      className="stage-bar"
      aria-label="Progress"
      data-more-before={more.before}
      data-more-after={more.after}
      onScroll={measure}
    >
      <ol ref={list}>
        {stages.map((stage, i) => {
          const previous = stages[i - 1];
          const joinsChunks = previous?.isChunk === true && stage.isChunk;
          const currentChunk = stage.isChunk && stage.state === "current";
          return (
            <Fragment key={stage.key}>
              {i > 0 && !joinsChunks ? <li className="stage-sep" aria-hidden="true" /> : null}
              <li data-stage={stage.key}>
                <button
                  type="button"
                  className={`stage stage-${stage.state}${stage.isChunk ? " stage-chunk" : ""}`}
                  title={stage.title}
                  aria-current={stage.state === "current" ? "step" : undefined}
                  onClick={() => nav.show(stage.panel, stage.planView)}
                >
                  {currentChunk ? `Chunk ${stage.label} of ${stages.filter((s) => s.isChunk).length}` : stage.label}
                </button>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
