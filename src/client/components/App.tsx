import { ClerkProvider, Show, SignInButton, UserButton, useAuth } from "@clerk/react";
import LinkShelf from "./LinkShelf";

const publishableKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;

const AuthenticatedShelf = () => {
  const { getToken } = useAuth();
  return <LinkShelf getToken={getToken} />;
};

const App = () => {
  if (!publishableKey) {
    return <p role="alert" className="p-5">Clerk is not configured. Set PUBLIC_CLERK_PUBLISHABLE_KEY.</p>;
  }

  return (
    <ClerkProvider publishableKey={publishableKey}>
      <header className="flex min-h-20 items-center justify-end p-4">
        <Show when="signed-out">
          <SignInButton mode="modal"><button type="button" className="btn btn-outline">Sign in</button></SignInButton>
        </Show>
        <Show when="signed-in"><UserButton /></Show>
      </header>
      <Show when="signed-in"><AuthenticatedShelf /></Show>
      <Show when="signed-out"><p className="p-5">Sign in to view your links.</p></Show>
    </ClerkProvider>
  );
};

export default App;
