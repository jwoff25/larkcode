import { type Message, msg, t, textOf } from "@larkcode/i18n";
import type { Proposal, Review, ReviewItem } from "@larkcode/schema";
import { assertNever, chunkName } from "@larkcode/schema";
import { InlineMarkdown, Markdown } from "../chat/markdown.js";
import { PatchView } from "../patch-view.js";
import { ReviewQuestionCard } from "../review-question.js";
import { rich } from "../rich.js";
import { useHarness, useSessionContext } from "../session-context.js";

const CATEGORY_LABELS: Readonly<Record<ReviewItem["category"], Message>> = {
  style: msg("Style preference"),
  bug: msg("Possible bug"),
  partial: msg("Unfinished"),
  "early-work": msg("Work from a later chunk"),
  "direction-change": msg("Change of direction"),
  ambiguous: msg("Question"),
};

/** The review of the user's edits: every item, what LarkCode will do with it, and the decisions it needs. */
export function ReviewPanel() {
  const { harness } = useHarness();
  const { review, pendingReviewItems } = harness;
  if (!review) {
    return (
      <div className="panel">
        <p className="muted">{t`When you edit a chunk and approve it, LarkCode's review of your edits appears here.`}</p>
      </div>
    );
  }
  return (
    <div className="panel review">
      <h2>{rich`Your edits to “${<InlineMarkdown text={chunkName(harness.plan, review.chunkId)} />}”`}</h2>
      <p>
        {pendingReviewItems.length === 0
          ? t`Nothing here needs you. Approve the chunk to finish.`
          : pendingReviewItems.length === 1
            ? t`1 item needs you before the chunk can be approved.`
            : t`${pendingReviewItems.length} items need you before the chunk can be approved.`}
      </p>
      <ol className="review-items">
        {review.items.map((item, i) => (
          <ReviewItemView key={item.hunks.join(",")} number={i + 1} item={item} review={review} />
        ))}
      </ol>
    </div>
  );
}

function ReviewItemView({ number, item, review }: { number: number; item: ReviewItem; review: Review }) {
  const files = [...new Set(review.hunks.filter((h) => item.hunks.includes(h.id)).map((h) => h.file))];
  return (
    <li>
      <span className={`badge category-${item.category}`}>{textOf(CATEGORY_LABELS[item.category])}</span>{" "}
      <strong>
        <InlineMarkdown text={item.summary} />
      </strong>{" "}
      <span className="muted">({files.join(", ")})</span>
      <ItemDetails number={number} item={item} review={review} />
    </li>
  );
}

function ItemDetails({ number, item, review }: { number: number; item: ReviewItem; review: Review }) {
  const { harness } = useHarness();
  switch (item.category) {
    case "style":
      return (
        <p>
          {t`Added to the project's conventions on approval:`} <InlineMarkdown text={item.convention} />
        </p>
      );
    case "direction-change":
      return (
        <p>
          {t`Added to the HLD's decisions log on approval:`} <InlineMarkdown text={item.specChange} />{" "}
          {t`After approval, LarkCode re-plans the later chunks that depend on it.`}
        </p>
      );
    case "early-work":
      return (
        <p>
          {item.completeness === "full"
            ? t`“${chunkName(harness.plan, item.chunkId)}”, done in full: that chunk will be skipped.`
            : t`Part of “${chunkName(harness.plan, item.chunkId)}”, done early: that chunk will be rewritten to build on it.`}
        </p>
      );
    case "bug":
      return (
        <>
          <div className="markdown">
            <Markdown text={item.problem} />
          </div>
          <ProposalView
            number={number}
            what="fix"
            proposal={item.fix}
            problem={item.fixProblem}
            decision={item.decision}
          />
        </>
      );
    case "partial":
      return (
        <>
          <p>
            {t`Missing:`} <InlineMarkdown text={item.missing} />
          </p>
          <ProposalView
            number={number}
            what="completion"
            proposal={item.completion}
            problem={item.completionProblem}
            decision={item.decision}
          />
        </>
      );
    case "ambiguous":
      return (
        <ReviewQuestionCard
          question={{ number, item }}
          count={review.items.filter((it) => it.category === "ambiguous").length}
          showsEdit
        />
      );
    default:
      return assertNever(item);
  }
}

/** What the panel says about a proposed fix to the user's code, and about a proposed completion of it. */
const PROPOSAL_TEXT = {
  fix: {
    accepted: msg("You accepted the fix."),
    rejected: msg("You rejected the fix."),
    applying: msg("Applying the fix"),
    proposed: msg("Proposed fix (it builds; nothing changes unless you accept it):"),
    accept: msg("Accept fix"),
  },
  completion: {
    accepted: msg("You accepted the completion."),
    rejected: msg("You rejected the completion."),
    applying: msg("Applying the completion"),
    proposed: msg("Proposed completion (it builds; nothing changes unless you accept it):"),
    accept: msg("Accept completion"),
  },
} as const;

/** Why there is no proposal, in a sentence. */
function missingProposal(what: ProposalProps["what"], problem: string | undefined): string {
  const why = problem ?? t`none was written.`;
  return what === "fix"
    ? t`No fix to offer: ${why} Fix it yourself if you like.`
    : t`No completion to offer: ${why} Fix it yourself if you like.`;
}

type ProposalProps = {
  number: number;
  what: "fix" | "completion";
  proposal: Proposal | null;
  problem: string | undefined;
  decision: "pending" | "accepted" | "rejected";
};

function ProposalView({ number, what, proposal, problem, decision }: ProposalProps) {
  const { controls } = useSessionContext();
  const { isBusy } = useHarness();
  const labels = PROPOSAL_TEXT[what];
  if (decision !== "pending") return <p className="muted">{textOf(labels[decision])}</p>;
  const decide = (choice: "accept" | "reject") =>
    void controls.run(
      choice === "accept" ? textOf(labels.applying) : t`Keeping your code`,
      "session.decideReviewItem",
      {
        item: number,
        decision: choice,
      },
    );
  return (
    <div className="proposal">
      {proposal ? (
        <>
          <p>{textOf(labels.proposed)}</p>
          {proposal.changes.map((change) => (
            <PatchView key={change.file} file={change.file} patch={change.patch} />
          ))}
          <button type="button" disabled={isBusy} onClick={() => decide("accept")}>
            {textOf(labels.accept)}
          </button>
        </>
      ) : (
        <p>{missingProposal(what, problem)}</p>
      )}
      <button type="button" disabled={isBusy} onClick={() => decide("reject")}>{t`Keep my code`}</button>
    </div>
  );
}
