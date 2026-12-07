import { useState } from "react";
import { Download } from "lucide-react";
import { apiRequest } from "./api";

const ExportData = ({
  getToken,
}: {
  getToken: () => Promise<string | null>;
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const download = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await apiRequest(getToken, "/api/links/export");
      const objectUrl = URL.createObjectURL(await response.blob());
      try {
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = "link-shelf-bookmarks.html";
        document.body.appendChild(link);
        try {
          link.click();
        } finally {
          link.remove();
        }
      } finally {
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      }
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Could not export bookmarks. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Export your bookmarks</h2>
      <p className="text-sm text-base-content/70">
        Download your saved links as an HTML file that can be imported into a
        browser or bookmark manager.
      </p>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={busy}
        onClick={download}
      >
        <Download size={16} aria-hidden="true" />
        {busy ? "Preparing…" : "Download bookmarks"}
      </button>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
    </div>
  );
};

export default ExportData;
