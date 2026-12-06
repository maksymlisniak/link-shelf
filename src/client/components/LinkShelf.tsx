import { useEffect, useRef, useState, type SubmitEvent } from "react";
import EmptyShelf from "./EmptyShelf";
import Hero from "./Hero";
import LinkCarousel, { type LinkCard } from "./LinkCarousel";

type LinkPage = { items: LinkCard[]; hasMore: boolean };

async function apiRequest(getToken: () => Promise<string | null>, url: string, init?: RequestInit): Promise<Response> {
  const token = await getToken();
  if (!token) throw new Error("Please sign in again.");
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error || `Request failed (${response.status})`);
  }
  return response;
}

const LinkShelf = ({ getToken }: { getToken: () => Promise<string | null> }) => {
  const addDialog = useRef<HTMLDialogElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<LinkCard[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [formError, setFormError] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<LinkCard | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setListError("");
    apiRequest(getToken, `/api/links?page=${page}&limit=20`, { signal: controller.signal })
      .then((response) => response.json() as Promise<LinkPage>)
      .then((data) => { setItems(data.items); setHasMore(data.hasMore); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setListError(error instanceof Error ? error.message : "Could not load links");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page, refresh, getToken]);

  const add = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError("");
    try {
      await apiRequest(getToken, "/api/links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      setUrl("");
      addDialog.current?.close();
      setPage(1);
      setRefresh((value) => value + 1);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Could not save link");
    } finally { setBusy(false); }
  };

  const remove = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setFormError("");
    try {
      await apiRequest(getToken, `/api/links/${selected.id}`, { method: "DELETE" });
      deleteDialog.current?.close();
      setSelected(null);
      if (items.length === 1 && page > 1) setPage(page - 1);
      setRefresh((value) => value + 1);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Could not delete link");
    } finally { setBusy(false); }
  };

  const openAddDialog = () => { setFormError(""); addDialog.current?.showModal(); urlInput.current?.focus(); };

  return (
    <>
      <Hero onAdd={openAddDialog} />
      <section className="min-h-72 p-5" aria-label="Saved links">
        {loading ? (
          <div role="status" aria-label="Loading links" className="flex w-full gap-4 overflow-hidden p-1">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} aria-hidden="true" className="card w-80 shrink-0 overflow-hidden bg-base-100 shadow-sm">
                <div className="skeleton h-44 w-full rounded-none" />
                <div className="card-body gap-3">
                  <div className="skeleton h-4 w-28" />
                  <div className="skeleton h-6 w-48" />
                  <div className="skeleton h-4 w-full" />
                  <div className="skeleton h-4 w-3/4" />
                  <div className="flex justify-end gap-2 mt-4"><div className="skeleton h-8 w-20" /><div className="skeleton h-8 w-20" /></div>
                </div>
              </div>
            ))}
          </div>
        ) : listError ? (
          <div role="alert"><p>{listError}</p><button className="btn btn-sm mt-2" type="button" onClick={() => setRefresh((value) => value + 1)}>Retry</button></div>
        ) : items.length === 0 ? (
          <EmptyShelf />
        ) : (
          <LinkCarousel items={items} onDelete={(item) => { setSelected(item); setFormError(""); deleteDialog.current?.showModal(); }} />
        )}
        {!loading && !listError && (page > 1 || hasMore) && (
          <div className="flex justify-center items-center gap-4 mt-4">
            <button type="button" className="btn btn-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span>Page {page}</span>
            <button type="button" className="btn btn-sm" disabled={!hasMore} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </section>
      <dialog ref={addDialog} className="modal" aria-labelledby="add-link-title" onCancel={(event) => { if (busy) event.preventDefault(); }}>
        <div className="modal-box">
          <h2 id="add-link-title" className="text-xl font-bold">Save a new link</h2>
          <form onSubmit={add}>
            <label className="form-control block mt-4" htmlFor="link-url">Link URL</label>
            <input ref={urlInput} id="link-url" className="input input-bordered w-full mt-2" type="url" required value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com" />
            {formError && <p className="text-error mt-3" role="alert">{formError}</p>}
            <div className="modal-action">
              <button type="button" className="btn" disabled={busy} onClick={() => addDialog.current?.close()}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Save link"}</button>
            </div>
          </form>
        </div>
      </dialog>
      <dialog ref={deleteDialog} className="modal" aria-labelledby="delete-link-title" onCancel={(event) => { if (busy) event.preventDefault(); }}>
        <div className="modal-box">
          <h2 id="delete-link-title" className="text-xl font-bold">Delete link?</h2>
          <p className="mt-4">Remove “{selected?.title}” from your shelf?</p>
          {formError && <p className="text-error mt-3" role="alert">{formError}</p>}
          <div className="modal-action">
            <button type="button" className="btn" disabled={busy} onClick={() => deleteDialog.current?.close()}>Cancel</button>
            <button type="button" className="btn btn-error" disabled={busy} onClick={remove}>{busy ? "Deleting…" : "Delete"}</button>
          </div>
        </div>
      </dialog>
    </>
  );
};

export default LinkShelf;
