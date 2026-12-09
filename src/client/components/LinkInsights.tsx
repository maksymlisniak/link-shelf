import { useId, useRef } from "react";
import { ExternalLink, X } from "lucide-react";

type LinkInsightsProps = {
  title: string;
  url: string;
  description?: string | null;
  summary: string;
  keyPoints?: string[] | null;
  readingMinutes?: number | null;
  tags?: string[];
};

export default function LinkInsights({
  title,
  url,
  description,
  summary,
  keyPoints,
  readingMinutes,
  tags = [],
}: LinkInsightsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  return (
    <>
      <div className="link-insight-preview">
        <p className="link-insight-label">
          AI summary
          {readingMinutes != null ? ` · ~${readingMinutes} min read` : ""}
        </p>
        <p className="link-insight-excerpt">{summary}</p>
        {tags.length > 0 && (
          <p className="link-insight-tags">
            {tags.slice(0, 2).join(" · ")}
            {tags.length > 2 ? ` · +${tags.length - 2}` : ""}
          </p>
        )}
        <button
          type="button"
          className="link-insight-open"
          onClick={() => dialog.current?.showModal()}
          aria-label={`View AI summary for ${title}`}
        >
          View summary <span aria-hidden="true">↗</span>
        </button>
      </div>
      <dialog ref={dialog} className="modal" aria-labelledby={headingId}>
        <div className="modal-box link-insight-dialog">
          <div className="link-insight-dialog-header">
            <div className="min-w-0">
              <p className="link-insight-label">
                AI summary
                {readingMinutes != null ? ` · ~${readingMinutes} min read` : ""}
              </p>
              <h2 id={headingId}>{title}</h2>
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="link-insight-source"
              >
                Open original page <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
            <form method="dialog">
              <button
                type="button"
                onClick={() => dialog.current?.close()}
                className="btn btn-ghost btn-sm btn-square"
                aria-label="Close summary"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </form>
          </div>
          <div className="link-insight-dialog-content">
            <section>
              <h3>Summary</h3>
              <p>{summary}</p>
            </section>
            {description && (
              <section>
                <h3>Page description</h3>
                <p>{description}</p>
              </section>
            )}
            {!!keyPoints?.length && (
              <section>
                <h3>Key points</h3>
                <ul>
                  {keyPoints.map((point, index) => (
                    <li key={`${index}-${point}`}>{point}</li>
                  ))}
                </ul>
              </section>
            )}
            {tags.length > 0 && (
              <section>
                <h3>Tags</h3>
                <div className="link-insight-tag-list">
                  {tags.map((tag, index) => (
                    <span key={`${index}-${tag}`}>{tag}</span>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
        <form method="dialog" className="modal-backdrop" aria-hidden="true">
          <button tabIndex={-1}>Close</button>
        </form>
      </dialog>
    </>
  );
}
