import { useEffect, useRef, useState } from "react";
import { apiRequest } from "./api";
import type { LinkCard } from "./LinkCarousel";

type LinkPage = { items: LinkCard[]; hasMore: boolean };

export function useLinkShelf(getToken: () => Promise<string | null>) {
  const [items, setItems] = useState<LinkCard[]>([]);
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [showUpdating, setShowUpdating] = useState(false);
  const [listError, setListError] = useState("");
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const mutationInFlight = useRef(false);
  const activeRequest = useRef<AbortController | null>(null);
  const currentList = useRef({ items, page });
  useEffect(() => {
    currentList.current = { items, page };
  }, [items, page]);

  const reload = () => {
    activeRequest.current?.abort();
    setRefresh((value) => value + 1);
  };

  useEffect(() => {
    if (
      loading ||
      !items.some(
        (item) =>
          item.scrapeStatus === "pending" ||
          item.enrichmentStatus === "pending",
      )
    )
      return;
    const delay = items.some((item) => item.scrapeStatus === "pending")
      ? 5000
      : 60000;
    const timer = setTimeout(() => setRefresh((value) => value + 1), delay);
    return () => clearTimeout(timer);
  }, [items, loading]);

  useEffect(() => {
    if (!loading || !hasLoaded) {
      setShowUpdating(false);
      return;
    }
    const timer = setTimeout(() => setShowUpdating(true), 500);
    return () => clearTimeout(timer);
  }, [loading, hasLoaded]);

  useEffect(() => {
    const nextSearch = searchInput.trim();
    if (nextSearch === search) return;
    const timer = setTimeout(() => {
      activeRequest.current?.abort();
      setPage(1);
      setSearch(nextSearch);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchInput, search]);

  useEffect(() => {
    const controller = new AbortController();
    activeRequest.current = controller;
    const timeout = setTimeout(() => {
      controller.abort();
      setListError("Loading is taking longer than expected. Please try again.");
      setLoading(false);
    }, 15000);
    setLoading(true);
    setListError("");
    const query = new URLSearchParams({ page: String(page), limit: "20" });
    if (search) query.set("q", search);
    apiRequest(getToken, `/api/links?${query}`, { signal: controller.signal })
      .then((response) => response.json() as Promise<LinkPage>)
      .then((data) => {
        if (!controller.signal.aborted) {
          setItems(data.items);
          setHasMore(data.hasMore);
          setHasLoaded(true);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setListError(
            error instanceof Error ? error.message : "Could not load links",
          );
      })
      .finally(() => {
        clearTimeout(timeout);
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      clearTimeout(timeout);
      controller.abort();
      if (activeRequest.current === controller) activeRequest.current = null;
    };
  }, [page, refresh, getToken, search]);

  const mutate = async (operation: () => Promise<void>, fallback: string) => {
    if (mutationInFlight.current) return false;
    mutationInFlight.current = true;
    setBusy(true);
    setFormError("");
    try {
      await operation();
      return true;
    } catch (error) {
      setFormError(error instanceof Error ? error.message : fallback);
      return false;
    } finally {
      mutationInFlight.current = false;
      setBusy(false);
    }
  };

  const save = (url: string) =>
    mutate(async () => {
      await apiRequest(getToken, "/api/links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      setPage(1);
      reload();
    }, "Could not save link");

  const remove = (id: number) =>
    mutate(async () => {
      await apiRequest(getToken, `/api/links/${id}`, { method: "DELETE" });
      const current = currentList.current;
      if (
        current.page > 1 &&
        current.items.length === 1 &&
        current.items[0].id === id
      )
        setPage(current.page - 1);
      reload();
    }, "Could not delete link");

  const changePage = (next: number) => {
    activeRequest.current?.abort();
    setPage(next);
  };

  return {
    items,
    page,
    searchInput,
    setSearchInput,
    search,
    hasMore,
    loading,
    hasLoaded,
    showUpdating,
    listError,
    formError,
    setFormError,
    busy,
    save,
    remove,
    reload,
    changePage,
  };
}
