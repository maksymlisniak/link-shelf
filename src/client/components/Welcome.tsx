import { SignInButton } from "@clerk/react";

const Welcome = () => (
  <section className="library">
    <div className="welcome-content">
      <p className="library-path">Your library</p>
      <h1>Keep the pages you want to remember.</h1>
      <p>Save articles, ideas, and websites in one private place. Find them again whenever you need them.</p>
      <SignInButton mode="modal"><button type="button" className="btn btn-primary btn-sm">Sign in to Link Shelf</button></SignInButton>
      <p className="welcome-note">Sign in or create an account to start your shelf.</p>
    </div>
  </section>
);

export default Welcome;
