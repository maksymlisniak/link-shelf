import { BookmarkPlus } from "lucide-react";

const EmptyShelf = () => (
  <div className="mx-auto flex max-w-xl flex-col items-center px-6 py-12 text-center sm:py-16">
    <div
      className="mb-6 flex h-16 w-16 items-center justify-center rounded-md bg-base-200 text-base-content/70"
      aria-hidden="true"
    >
      <BookmarkPlus
        className="h-8 w-8 text-base-content/70"
        strokeWidth={1.5}
      />
    </div>
    <h2 className="text-lg font-semibold tracking-tight">
      No links saved yet.
    </h2>
    <p className="mt-3 max-w-sm leading-relaxed text-base-content/60">
      Keep the things you want to come back to in one place. Start by adding
      your first link.
    </p>
  </div>
);

export default EmptyShelf;
