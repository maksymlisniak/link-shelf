import { ClerkProvider, Show, UserButton, useAuth } from "@clerk/react";
import LinkShelf from "./LinkShelf";
import Welcome from "./Welcome";
import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import ExportData from "./ExportData";

const publishableKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;

const AuthenticatedShelf = () => {
  const { getToken, userId } = useAuth();
  return <LinkShelf key={userId} getToken={getToken} />;
};

const AuthContent = () => {
  const { isLoaded, getToken } = useAuth();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (isLoaded) return;
    const timer = setTimeout(() => setSlow(true), 15000);
    return () => clearTimeout(timer);
  }, [isLoaded]);
  useEffect(() => {
    if (isLoaded) document.getElementById("user-menu-placeholder")?.remove();
  }, [isLoaded]);
  if (!isLoaded)
    return (
      <div role="status" aria-label="Loading Link Shelf">
        <div className="hero min-h-[50vh] bg-base-200">
          <div className="hero-content py-16 text-center">
            <div className="max-w-md">
              <h1 className="text-5xl font-bold">
                Your links, all in one place
              </h1>
              <p className="py-6">
                Save interesting links to your shelf and find them again
                whenever you need them.
              </p>
              <div className="skeleton mx-auto h-12 w-40" />
            </div>
          </div>
        </div>
        <div className="flex gap-4 overflow-hidden p-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-64 w-80 shrink-0" />
          ))}
        </div>
        {slow && (
          <div className="px-5 pb-5">
            <p>
              Sign-in is taking longer than expected. Check your connection and
              try reloading.
            </p>
            <button
              className="btn btn-sm mt-2"
              type="button"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
          </div>
        )}
      </div>
    );
  return (
    <>
      {document.getElementById("user-menu") &&
        createPortal(
          <Show when="signed-in">
            <UserButton>
              <UserButton.UserProfilePage
                label="Export data"
                url="export-data"
                labelIcon={<Download size={18} />}
              >
                <ExportData getToken={getToken} />
              </UserButton.UserProfilePage>
            </UserButton>
          </Show>,
          document.getElementById("user-menu")!,
        )}
      <Show when="signed-in">
        <AuthenticatedShelf />
      </Show>
      <Show when="signed-out">
        <Welcome />
      </Show>
    </>
  );
};

const App = () => {
  if (!publishableKey) {
    return (
      <p role="alert" className="p-5">
        Clerk is not configured. Set PUBLIC_CLERK_PUBLISHABLE_KEY.
      </p>
    );
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      appearance={{
        variables: {
          colorBackground: "var(--color-base-100)",
          colorForeground: "var(--color-base-content)",
          colorPrimary: "var(--color-primary)",
          colorDanger: "var(--color-error)",
        },
      }}
    >
      <AuthContent />
    </ClerkProvider>
  );
};

export default App;
