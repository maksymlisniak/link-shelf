import { ClerkProvider, Show, SignInButton, UserButton, useAuth } from "@clerk/react";
import LinkShelf from "./LinkShelf";

const publishableKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;

const AuthenticatedShelf = () => {
  const { getToken } = useAuth();
  return <LinkShelf getToken={getToken} />;
};

const AuthContent = () => {
  const { isLoaded } = useAuth();
  if (!isLoaded) return (
    <div role="status" aria-label="Loading Link Shelf">
      <div className="min-h-20 p-4 flex justify-end"><div className="skeleton h-10 w-20" /></div>
      <div className="hero min-h-[50vh] bg-base-200"><div className="flex w-full max-w-md flex-col items-center gap-6 p-8"><div className="skeleton h-12 w-4/5" /><div className="skeleton h-5 w-full" /><div className="skeleton h-12 w-40" /></div></div>
      <div className="flex gap-4 overflow-hidden p-5">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-64 w-80 shrink-0" />)}</div>
    </div>
  );
  return <>
    <header className="flex min-h-20 items-center justify-end p-4">
      <Show when="signed-out"><SignInButton mode="modal"><button type="button" className="btn btn-outline">Sign in</button></SignInButton></Show>
      <Show when="signed-in"><UserButton /></Show>
    </header>
    <Show when="signed-in"><AuthenticatedShelf /></Show>
    <Show when="signed-out"><p className="p-5">Sign in to view your links.</p></Show>
  </>;
};

const App = () => {
  if (!publishableKey) {
    return <p role="alert" className="p-5">Clerk is not configured. Set PUBLIC_CLERK_PUBLISHABLE_KEY.</p>;
  }

  return (
    <ClerkProvider publishableKey={publishableKey}>
      <AuthContent />
    </ClerkProvider>
  );
};

export default App;
