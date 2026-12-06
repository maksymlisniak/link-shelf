import { ClerkProvider, Show, SignInButton, UserButton } from "@clerk/react";
import LinkShelf from "./LinkShelf";

const publishableKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;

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
      <LinkShelf />
    </ClerkProvider>
  );
};

export default App;
