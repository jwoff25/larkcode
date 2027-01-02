import { t, textOf } from "@larkcode/i18n";
import { type Chunk, fileKind, isNewFile, TOP_FOLDER } from "@larkcode/schema";
import { type FocusEvent, type MouseEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { groupChangedFiles } from "../file-groups.js";
import { FILE_KIND_LABELS, fileKindClass } from "../file-kinds.js";
import { NewFileTag } from "../new-file-tag.js";

/** How long the pointer rests on a tab or folder before its description shows. */
const SHOW_DELAY_MS = 250;

interface Tip {
  /** The tab or label it describes, so it can say which one it belongs to. */
  owner: string;
  purpose: string | undefined;
  detail: string;
  left: number;
  top: number;
}

/**
 * The chunk's files as tabs, grouped by the folder they affect (named once per group, tests beside the code they check),
 * with the files the chunk creates tagged "new".
 * Resting on a tab or a folder name shows a short card saying what it's for, as the explainer described it, with the
 * full path underneath; chunks explained before LarkCode described files show only the path.
 */
export function FileTabs({
  chunk,
  selected,
  onSelect,
}: {
  chunk: Pick<Chunk, "changes" | "unitTests" | "filePurposes" | "folderPurposes">;
  selected: string;
  onSelect: (file: string) => void;
}) {
  const groups = useMemo(
    () =>
      groupChangedFiles(
        chunk.changes.map((c) => c.file),
        chunk.unitTests,
      ),
    [chunk.changes, chunk.unitTests],
  );
  const filesWithTests = new Set((chunk.unitTests ?? []).map((t) => t.file));
  const newFiles = new Set(chunk.changes.filter((c) => isNewFile(c.patch)).map((c) => c.file));
  const filePurpose = new Map((chunk.filePurposes ?? []).map((p) => [p.file, p.purpose]));
  const folderPurpose = new Map((chunk.folderPurposes ?? []).map((p) => [p.folder, p.purpose]));
  const tip = useHoverTip();

  return (
    <div role="tablist" aria-label={t`Files in this chunk`} className="file-groups">
      {groups.map((group) => {
        const folderPath = group.folder ? `${group.folder}/` : t`The project's top folder`;
        const folderAbout = folderPurpose.get(group.folder || TOP_FOLDER);
        return (
          <div key={group.folder} className="file-group">
            {groups.length > 1 || group.folder ? (
              // Not focusable: the tabs are what keyboard users move between, and each tab's description says enough.
              <span className="file-group-label" {...tip.on(`folder:${group.folder}`, folderAbout, folderPath)}>
                {group.label ? `${group.label}/` : t`top level`}
              </span>
            ) : null}
            {group.files.map(({ path, name, from }) => {
              const kind = `${textOf(FILE_KIND_LABELS[fileKind(path)])}${from ? t`, kept in ${from}/` : ""}`;
              return (
                <button
                  key={path}
                  type="button"
                  role="tab"
                  className={`file-tab ${fileKindClass(path)}`}
                  aria-label={`${path}${newFiles.has(path) ? t`, new file` : ""}${filesWithTests.has(path) ? t`, unit tests` : ""}`}
                  aria-selected={path === selected}
                  onClick={() => onSelect(path)}
                  {...tip.on(`file:${path}`, filePurpose.get(path), `${path} · ${kind}`)}
                >
                  <span className="file-tab-name">{name}</span>
                  {newFiles.has(path) ? <NewFileTag /> : null}
                  {filesWithTests.has(path) ? <span className="unit-test-tag">{t`unit tests`}</span> : null}
                </button>
              );
            })}
          </div>
        );
      })}
      {tip.card}
    </div>
  );
}

/**
 * A description card shown under whatever the pointer rests on (or keyboard focus reaches). It's drawn on the page's
 * body at a fixed spot, because the header the tabs sit in scrolls and would clip it.
 */
function useHoverTip() {
  const id = useId();
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Scrolling moves the tab away from the card, so the card goes.
  useEffect(() => {
    if (!tip) return;
    const hide = () => setTip(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [tip]);

  const show = (owner: string, purpose: string | undefined, detail: string, element: Element, delay: number) => {
    clearTimeout(timer.current);
    const rect = element.getBoundingClientRect();
    const place = () => setTip({ owner, purpose, detail, left: rect.left, top: rect.bottom + 6 });
    if (delay === 0) place();
    else timer.current = setTimeout(place, delay);
  };
  const hide = () => {
    clearTimeout(timer.current);
    setTip(null);
  };

  return {
    on: (owner: string, purpose: string | undefined, detail: string) => ({
      onMouseEnter: (event: MouseEvent<HTMLElement>) =>
        show(owner, purpose, detail, event.currentTarget, SHOW_DELAY_MS),
      onMouseLeave: hide,
      onFocus: (event: FocusEvent<HTMLElement>) => show(owner, purpose, detail, event.currentTarget, 0),
      onBlur: hide,
      "aria-describedby": tip?.owner === owner ? id : undefined,
    }),
    card: tip
      ? createPortal(
          <div
            role="tooltip"
            id={id}
            className="file-tip"
            // Kept inside the window on the right; the card is at most 320px wide.
            style={{ left: Math.max(8, Math.min(tip.left, window.innerWidth - 328)), top: tip.top }}
          >
            {tip.purpose ? <p className="file-tip-purpose">{tip.purpose}</p> : null}
            <p className="file-tip-detail">{tip.detail}</p>
          </div>,
          document.body,
        )
      : null,
  };
}
