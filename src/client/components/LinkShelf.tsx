import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { useLinkShelf } from "./useLinkShelf";
import { Plus } from "lucide-react";
import EmptyShelf from "./EmptyShelf";

import LinkCarousel, { type LinkCard } from "./LinkCarousel";

const LinkShelf = ({
  getToken,
}: {
  getToken: () => Promise<string | null>;
}) => {
  const addDialog = useRef<HTMLDialogElement>(null);
  const floatingButton = useRef<HTMLButtonElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const { items, page, searchInput, setSearchInput, search, hasMore, loading,
    hasLoaded, showUpdating, listError, formError, setFormError, busy,
    save, remove, reload, changePage } = useLinkShelf(getToken);
  const [url, setUrl] = useState("");
  const [selected, setSelected] = useState<LinkCard | null>(null);

  useEffect(() => {
    const footer = document.querySelector<HTMLElement>(".site-footer");
    const button = floatingButton.current;
    if (!footer || !button) return;

    const updatePosition = () => {
      const footerOverlap = window.innerHeight - footer.getBoundingClientRect().top + 16;
      button.style.setProperty("--footer-offset", `${Math.max(0, footerOverlap)}px`);
    };
    updatePosition();
    window.addEventListener("scroll", updatePosition, { passive: true });
    window.addEventListener("resize", updatePosition);
    const observer = new ResizeObserver(updatePosition);
    observer.observe(footer);
    return () => {
      window.removeEventListener("scroll", updatePosition);
      window.removeEventListener("resize", updatePosition);
      observer.disconnect();
    };
  }, []);

  const add = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (await save(url)) {
      setUrl("");
      addDialog.current?.close();
    }
  };

  const confirmRemove = async () => {
    if (selected && await remove(selected.id)) {
      deleteDialog.current?.close();
      setSelected(null);
    }
  };

  const openAddDialog = () => {
    setFormError("");
    addDialog.current?.showModal();
    urlInput.current?.focus();
  };

  return (
    <>
      <section className="library" aria-label="Saved links">
        <div className="library-heading">
          <div>
            <p className="library-path">Your library</p>
            <h1>All links</h1>
            <p className="library-subtitle">Your saved pages, in one place.</p>
          </div>
        </div>
        <button
          type="button"
          ref={floatingButton}
          className="btn btn-primary library-add-floating"
          onClick={openAddDialog}
        >
          <Plus size={18} aria-hidden="true" />
          <span className="library-add-floating-label">Save a new link</span>
        </button>
        <div className="library-toolbar" role="search">
          <label htmlFor="search-links" className="sr-only">
            Search saved links
          </label>
          <input
            id="search-links"
            type="search"
            className="input input-bordered w-full library-search"
            maxLength={200}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search your links…"
          />
        </div>
        {hasLoaded && (
          <div className="min-h-6 text-sm text-base-content/60" role="status">
            {showUpdating ? "Updating links…" : ""}
          </div>
        )}
        {listError && (
          <div role="alert" className="mb-3">
            <p>{listError}</p>
            <button
              className="btn btn-sm mt-2"
              type="button"
              onClick={reload}
            >
              Retry
            </button>
          </div>
        )}
        {loading && !hasLoaded ? (
          <div
            role="status"
            aria-label="Loading links"
            className="link-grid"
          >
            {Array.from({ length: 4 }, (_, index) => (
              <div
                key={index}
                aria-hidden="true"
                className="link-card"
              >
                <div className="skeleton aspect-video w-full rounded-none" />
                <div className="card-body gap-3">
                  <div className="skeleton h-4 w-28" />
                  <div className="skeleton h-6 w-48" />
                  <div className="skeleton h-4 w-full" />
                  <div className="skeleton h-4 w-3/4" />
                  <div className="flex justify-end gap-2 mt-4">
                    <div className="skeleton h-8 w-20" />
                    <div className="skeleton h-8 w-20" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : !hasLoaded ? null : items.length === 0 && search ? (
          <p role="status" className="py-10 text-center text-base-content/70">
            No links found. Try a different search.
          </p>
        ) : items.length === 0 ? (
          <EmptyShelf />
        ) : (
          <LinkCarousel
            items={items}
            onDelete={(item) => {
              setSelected(item);
              setFormError("");
              deleteDialog.current?.showModal();
            }}
          />
        )}
        {hasLoaded && (page > 1 || hasMore) && (
          <div className="flex justify-center items-center gap-4 mt-4">
            <button
              type="button"
              className="btn btn-sm"
              disabled={loading || !!listError || page === 1}
              onClick={() => changePage(page - 1)}
            >
              Previous
            </button>
            <span>Page {page}</span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={loading || !!listError || !hasMore}
              onClick={() => changePage(page + 1)}
            >
              Next
            </button>
          </div>
        )}
      </section>
      <dialog
        ref={addDialog}
        className="modal"
        aria-labelledby="add-link-title"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <div className="modal-box">
          <h2 id="add-link-title" className="text-xl font-bold">
            Save a new link
          </h2>
          <form onSubmit={add}>
            <label className="form-control block mt-4" htmlFor="link-url">
              Link URL
            </label>
            <input
              ref={urlInput}
              id="link-url"
              className="input input-bordered w-full mt-2"
              type="url"
              required
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com"
            />
            {formError && (
              <p className="text-error mt-3" role="alert">
                {formError}
              </p>
            )}
            <div className="modal-action">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => addDialog.current?.close()}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? "Saving…" : "Save link"}
              </button>
            </div>
          </form>
        </div>
      </dialog>
      <dialog
        ref={deleteDialog}
        className="modal"
        aria-labelledby="delete-link-title"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <div className="modal-box">
          <h2 id="delete-link-title" className="text-xl font-bold">
            Delete link?
          </h2>
          <p className="mt-4">Remove “{selected?.title}” from your shelf?</p>
          {formError && (
            <p className="text-error mt-3" role="alert">
              {formError}
            </p>
          )}
          <div className="modal-action">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => deleteDialog.current?.close()}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-error"
              disabled={busy}
              onClick={confirmRemove}
            >
              {busy ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
};

export default LinkShelf;
