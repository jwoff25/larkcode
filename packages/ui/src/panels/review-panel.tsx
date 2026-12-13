import type { EditCategory, Proposal, Review, ReviewItem } from "@larkcode/schema";
import { assertNever, chunkName, EditCategorySchema } from "@larkcode/schema";
import { useId, useState } from "react";
import { InlineMarkdown, Markdown } from "../chat/markdown.js";
import { useHarness, useSessionContext } from "../session-context.js";

const CATEGORY_LABELS: Readonly<Record<ReviewItem["category"], string>> = {
  style: "Style preference",
  bug: "Possible bug",
  partial: "Unfinished",
  "early-work": "Work from a later chunk",
  "direction-change": "Change of direction",
  ambiguous: "Question",
};

/** The review of the user's edits: every item, what LarkCode will do with it, and the decisions it needs. */
export function ReviewPanel() {
  const { harness } = useHarness();
  const { review, pendingReviewItems } = harness;
  if (!review) {
    return (
      <div className="panel">
        <p className="muted">When you edit a chunk and approve it, LarkCode's review of your edits appears here.</p>
      </div>
    );
  }
  return (
    <div className="panel review">
      <h2>
        Your edits to “<InlineMarkdown text={chunkName(harness.plan, review.chunkId)} />”
      </h2>
      <p>
        {pendingReviewItems.length === 0
          ? "Nothing here needs you. Approve the chunk to finish."
          : `${pendingReviewItems.length} item${pendingReviewItems.length === 1 ? " needs" : "s need"} you before the chunk can be approved.`}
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
      <span className={`badge category-${item.category}`}>{CATEGORY_LABELS[item.category]}</span>{" "}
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
          Added to the project's conventions on approval: <InlineMarkdown text={item.convention} />
        </p>
      );
    case "direction-change":
      return (
        <p>
          Added to the spec's decisions log on approval: <InlineMarkdown text={item.specChange} /> After approval,
          LarkCode re-plans the later chunks that depend on it.
        </p>
      );
    case "early-work":
      return (
        <p>
          {item.completeness === "full"
            ? `“${chunkName(harness.plan, item.chunkId)}”, done in full: that chunk will be skipped.`
            : `Part of “${chunkName(harness.plan, item.chunkId)}”, done early: that chunk will be rewritten to build on it.`}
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
            Missing: <InlineMarkdown text={item.missing} />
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
      return <AmbiguousItem number={number} question={item.question} review={review} hunks={item.hunks} />;
    default:
      return assertNever(item);
  }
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
  if (decision !== "pending")
    return (
      <p className="muted">
        You {decision} the {what}.
      </p>
    );
  const decide = (choice: "accept" | "reject") =>
    void controls.run(choice === "accept" ? `Applying the ${what}` : "Keeping your code", "session.decideReviewItem", {
      item: number,
      decision: choice,
    });
  return (
    <div className="proposal">
      {proposal ? (
        <>
          <p>Proposed {what} (it builds; nothing changes unless you accept it):</p>
          {proposal.changes.map((change) => (
            <pre key={change.file} className="patch">
              {change.patch.trimEnd()}
            </pre>
          ))}
          <button type="button" disabled={isBusy} onClick={() => decide("accept")}>
            Accept {what}
          </button>
        </>
      ) : (
        <p>
          No {what} to offer: {problem ?? "none was written."} Fix it yourself if you like.
        </p>
      )}
      <button type="button" disabled={isBusy} onClick={() => decide("reject")}>
        Keep my code
      </button>
    </div>
  );
}

const ANSWER_LABELS: Readonly<Record<EditCategory, string>> = {
  partial: "Unfinished work",
  bug: "A bug",
  style: "A style preference",
  "early-work": "Work from a later chunk",
  "direction-change": "A change of direction",
};

function AmbiguousItem({
  number,
  question,
  review,
  hunks,
}: {
  number: number;
  question: string;
  review: Review;
  hunks: readonly string[];
}) {
  const { controls } = useSessionContext();
  const { isBusy } = useHarness();
  const [answer, setAnswer] = useState<EditCategory>("partial");
  const id = useId();
  return (
    <div className="question">
      <div className="markdown">
        <Markdown text={question} />
      </div>
      {review.hunks
        .filter((h) => hunks.includes(h.id))
        .map((hunk) => (
          <pre key={hunk.id} className="patch">
            {hunk.patch.trimEnd()}
          </pre>
        ))}
      <label htmlFor={id}>This edit is</label>
      <select
        id={id}
        value={answer}
        disabled={isBusy}
        onChange={(event) => {
          const parsed = EditCategorySchema.safeParse(event.target.value);
          if (parsed.success) setAnswer(parsed.data);
        }}
      >
        {EditCategorySchema.options.map((category) => (
          <option key={category} value={category}>
            {ANSWER_LABELS[category]}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={isBusy}
        onClick={() =>
          void controls.run("Recording your answer", "session.answerReviewItem", { item: number, category: answer })
        }
      >
        Answer
      </button>
    </div>
  );
}
