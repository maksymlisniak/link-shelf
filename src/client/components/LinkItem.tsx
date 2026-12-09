import { useState } from "react";
import { Link, Share2, Trash2 } from "lucide-react";
import LinkInsights from "./LinkInsights";

type LinkItemProps = {
  title: string;
  url: string;
  host: string;
  description: string | null;
  image: string | null;
  createdAt: string;
  scrapeStatus?: string;
  aiSummary?: string | null;
  aiKeyPoints?: string[] | null;
  readingMinutes?: number | null;
  tags?: string[];
  onDelete: () => void;
  lazy?: boolean;
};

const LinkItem = ({
  title,
  url,
  host,
  description,
  image,
  createdAt,
  scrapeStatus,
  aiSummary,
  aiKeyPoints,
  readingMinutes,
  tags,
  onDelete,
  lazy = false,
}: LinkItemProps) => {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [shareMessage, setShareMessage] = useState("");
  const date = new Date(createdAt);
  const validDate = !Number.isNaN(date.getTime());
  const now = new Date();
  const days = validDate
    ? Math.round(
        (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) -
          Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) /
          86400000,
      )
    : -1;
  const formattedDate = validDate
    ? new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(date)
    : "";
  const friendlyDate =
    days === 0
      ? "Today"
      : days === 1
        ? "Yesterday"
        : days > 1 && days < 7
          ? `${days} days ago`
          : formattedDate;

  const share = async () => {
    setShareMessage("");
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setShareMessage("Link copied to clipboard.");
      } else {
        setShareMessage(
          "Sharing is unavailable. Copy the link from the title instead.",
        );
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setShareMessage(
        "Couldn't share the link. Copy it from the title instead.",
      );
    }
  };

  return (
    <div className="link-grid-item">
      <article className="link-card">
        <figure className="link-preview">
          {image && image !== failedImage ? (
            <img
              className="h-full w-full object-cover"
              src={image}
              alt=""
              loading={lazy ? "lazy" : "eager"}
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setFailedImage(image)}
            />
          ) : (
            <Link
              className="h-8 w-8 text-base-content/25"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          )}
        </figure>
        <div className="link-card-body">
          <p className="text-sm text-base-content/60">{host}</p>
          <h2 className="link-card-title">
            <a
              className="link link-hover"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {title}
            </a>
          </h2>
          {description && !aiSummary && (
            <p className="link-card-description">{description}</p>
          )}
          {validDate && (
            <p className="text-xs text-base-content/60">
              Saved{" "}
              <time dateTime={date.toISOString()} title={formattedDate}>
                {friendlyDate}
              </time>
            </p>
          )}
          {scrapeStatus === "pending" && (
            <p className="text-xs text-base-content/60">
              Preparing page content…
            </p>
          )}
          {scrapeStatus === "failed" && (
            <p className="text-xs text-error">
              Could not prepare page content.
            </p>
          )}
          {aiSummary && (
            <LinkInsights
              title={title}
              url={url}
              description={description}
              summary={aiSummary}
              keyPoints={aiKeyPoints}
              readingMinutes={readingMinutes}
              tags={tags}
            />
          )}
          {shareMessage && (
            <p role="status" className="text-sm">
              {shareMessage}
            </p>
          )}
          <div className="link-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-square"
              onClick={share}
              aria-label={`Share ${title}`}
              title="Share"
            >
              <Share2 size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-square"
              onClick={onDelete}
              aria-label={`Delete ${title}`}
              title="Delete"
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </article>
    </div>
  );
};

export default LinkItem;
