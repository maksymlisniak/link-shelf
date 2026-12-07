type Bookmark = { url: string; title: string; createdAt: Date };

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ]!,
  );
}

export function renderBookmarks(links: Bookmark[]): string {
  const entries = links
    .map(
      (link) =>
        `    <DT><A HREF="${escapeHtml(link.url)}" ADD_DATE="${Math.floor(link.createdAt.getTime() / 1000)}">${escapeHtml(link.title)}</A>`,
    )
    .join("\n");
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${entries}${entries ? "\n" : ""}</DL><p>\n`;
}
