import { SignInButton } from "@clerk/react";
import { Bookmark, Link2, Sparkles } from "lucide-react";

const Welcome = () => (
  <section className="bg-base-200 px-6 py-20 sm:py-28">
    <div className="mx-auto flex max-w-3xl flex-col items-center text-center">
      <div
        className="mb-7 flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/20 text-base-content/80"
        aria-hidden="true"
      >
        <Bookmark size={30} strokeWidth={1.5} />
      </div>
      <h1 className="max-w-2xl text-4xl font-bold tracking-tight sm:text-5xl">
        Your links, all in one place
      </h1>
      <p className="mt-6 max-w-xl text-lg leading-relaxed text-base-content/70">
        Save the articles, ideas, and websites you want to come back to. Your
        personal shelf is ready whenever you are.
      </p>
      <SignInButton mode="modal">
        <button type="button" className="btn btn-primary mt-8">
          Get started
        </button>
      </SignInButton>
      <p className="mt-4 text-sm text-base-content/55">
        Sign in or create an account to start your shelf.
      </p>
    </div>
    <div className="mx-auto mt-16 grid max-w-2xl gap-4 sm:grid-cols-2">
      <div className="rounded-2xl bg-base-100 p-6">
        <Link2
          className="mb-4 text-base-content/60"
          size={22}
          aria-hidden="true"
        />
        <h2 className="font-semibold">Save what matters</h2>
        <p className="mt-2 text-sm leading-relaxed text-base-content/60">
          Keep useful links together instead of losing them in open tabs.
        </p>
      </div>
      <div className="rounded-2xl bg-base-100 p-6">
        <Sparkles
          className="mb-4 text-base-content/60"
          size={22}
          aria-hidden="true"
        />
        <h2 className="font-semibold">Find it again</h2>
        <p className="mt-2 text-sm leading-relaxed text-base-content/60">
          See your saved pages with their titles and previews.
        </p>
      </div>
    </div>
  </section>
);

export default Welcome;
