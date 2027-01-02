import { t } from "@larkcode/i18n";
import type { HarnessView } from "@larkcode/rpc";
import type { Phase } from "@larkcode/schema";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { DockPanelId } from "./layout-presets.js";
import { useSessionContext } from "./session-context.js";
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
  /**
   * The chunk a click goes to, for an approved chunk before the one on show (to look at it again) or a chunk kept
   * after it (to come forward again); otherwise a click only opens `panel`.
   */
  goTo?: string;
}

const BEFORE_LLD: ReadonlySet<Phase> = new Set(["INIT", "SPEC", "SPEC_REVIEW"]);
const LLD_PHASES: ReadonlySet<Phase> = new Set(["ANSWER_KEY", "PLAN", "PLAN_REVIEW"]);

/** Where the session is, as the steps of the header's stage bar: Request, HLD, LLD, each chunk, Done. */
export function stagesFor(
  harness: Pick<HarnessView, "phase" | "request" | "plan" | "chunkId" | "keptChunks">,
): Stage[] {
  const { phase, request, plan, chunkId, keptChunks } = harness;
  const hasRequest = Boolean(request?.trim());
  const isDone = phase === "DONE";
  const pastHld = !BEFORE_LLD.has(phase);
  const pastLld = pastHld && !LLD_PHASES.has(phase);
  const stages: Stage[] = [
    {
      key: "request",
      label: t`Request`,
      title: t`What you asked for`,
      state: hasRequest || pastHld ? "done" : "current",
      panel: "plan",
      planView: "hld",
      isChunk: false,
    },
    {
      key: "hld",
      label: "HLD",
      title: t`The High Level Design`,
      state: pastHld ? "done" : hasRequest ? "current" : "todo",
      panel: "plan",
      planView: "hld",
      isChunk: false,
    },
    {
      key: "lld",
      label: "LLD",
      title: t`The Low Level Design and its chunks`,
      state: pastLld ? "done" : pastHld ? "current" : "todo",
      panel: "plan",
      planView: "lld",
      isChunk: false,
    },
  ];
  const chunks = plan.chunks.filter((chunk) => chunk.status !== "superseded");
  const current = chunks.find((chunk) => chunk.id === chunkId);
  // Coming forward to a kept chunk goes through the approved ones, so only from an approved chunk on show.
  const canGoForward = phase === "AWAIT_DECISION" && current?.status === "approved";
  let isAhead = false;
  chunks.forEach((chunk, i) => {
    const isCurrent = pastLld && !isDone && chunk.id === chunkId;
    const kept = isAhead ? keptChunks.find((k) => k.chunkId === chunk.id) : undefined;
    const isFinished =
      chunk.status === "approved" || chunk.status === "partial" || chunk.status === "skipped" || kept?.isApproved;
    const goTo =
      (pastLld && !isCurrent && !isAhead && chunk.status === "approved") || (canGoForward && kept)
        ? chunk.id
        : undefined;
    const note =
      chunk.status === "skipped" ? ` ${t`(skipped)`}` : kept?.isApproved ? ` ${t`(approved, kept for later)`}` : "";
    stages.push({
      key: `chunk-${chunk.id}`,
      label: String(i + 1),
      title: t`Chunk ${i + 1} of ${chunks.length}: ${chunk.title}${note}`,
      state: isCurrent ? "current" : isFinished ? "done" : "todo",
      panel: isCurrent ? "changes" : "plan",
      planView: isCurrent ? undefined : "lld",
      isChunk: true,
      ...(goTo === undefined ? {} : { goTo }),
    });
    if (chunk.id === chunkId) isAhead = true;
  });
  stages.push({
    key: "done",
    label: t`Done`,
    title: t`Every chunk approved`,
    state: isDone ? "current" : "todo",
    panel: "history",
    isChunk: false,
  });
  return stages;
}

/**
 * The session's steps across the header, so where you are and what's left reads at a glance. Clicking a step opens
 * the panel that shows it: the HLD or LLD in Plan, the chunk you're on in the Changes tab, the rest of the chunks in the LLD,
 * and History at the end. Clicking an approved chunk before the one on show goes back to look at it again, and
 * clicking a chunk kept after it comes forward again.
 */
export function StageBar({ harness }: { harness: HarnessView }) {
  const nav = useWorkspaceNav();
  const { state, controls } = useSessionContext();
  const isBusy = state.busy !== undefined || harness.chatMode === "explain";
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
      aria-label={t`Progress`}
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
                  onClick={() => {
                    if (stage.goTo === undefined || isBusy) nav.show(stage.panel, stage.planView);
                    else void controls.run(t`Go to chunk ${stage.label}`, "session.goToChunk", { chunkId: stage.goTo });
                  }}
                >
                  {currentChunk ? t`Chunk ${stage.label} of ${stages.filter((s) => s.isChunk).length}` : stage.label}
                </button>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
