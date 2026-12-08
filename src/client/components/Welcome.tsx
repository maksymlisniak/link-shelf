import { SignInButton } from "@clerk/react";
import { ArrowDown, ArrowRight, Link } from "lucide-react";
import "./Welcome.css";

const SignIn = ({ children }: { children: React.ReactNode }) => (
  <SignInButton mode="modal"><button type="button" className="landing-cta">{children}<ArrowRight size={16} aria-hidden="true" /></button></SignInButton>
);

const Welcome = () => (
  <div className="landing">
    <section className="landing-hero" aria-labelledby="landing-title">
      <div className="landing-hero-copy">
        <p className="landing-intro">A quieter place for everything worth keeping.</p>
        <h1 id="landing-title">The internet is full of good things.<br /><em>Keep yours close.</em></h1>
        <p className="landing-lede">Save the articles, ideas, and websites you want to come back to. Saved Curiosity keeps them together, makes them searchable, and helps you remember why they mattered.</p>
        <div className="landing-actions"><SignIn>Start your shelf</SignIn><a href="#how-it-works">See how it works <ArrowDown size={15} aria-hidden="true" /></a></div>
        <p className="landing-aside">Your links, your own space.</p>
      </div>
      <div className="landing-art" aria-hidden="true">
        <div className="landing-art-frame">
          <div className="landing-art-sheet landing-art-sheet-back" />
          <div className="landing-art-sheet landing-art-sheet-middle" />
          <div className="landing-art-sheet landing-art-sheet-front"><Link size={42} strokeWidth={1.3} /></div>
          <div className="landing-art-shelf" />
        </div>
      </div>
    </section>
    <section className="landing-story" id="how-it-works">
      <div className="story-heading"><h2>Save it now.<br /><em>Find it when it counts.</em></h2><p>Good links tend to get lost in the places we put them. Give them a home that makes coming back easy.</p></div>
      <div className="story-steps">
        <article><span>01</span><div><h3>Save a link</h3><p>Paste a URL and keep the page in your personal library.</p></div></article>
        <article><span>02</span><div><h3>Let the details come to you</h3><p>Saved Curiosity fetches page details and creates a short summary, key points, and tags in the background.</p></div></article>
        <article><span>03</span><div><h3>Find your way back</h3><p>Search your saved links and their details when you need an idea again.</p></div></article>
      </div>
    </section>
    <section className="landing-bottom"><div><h2>A small space for<br /><em>your next big idea.</em></h2><p>Your library is private to your account. Share individual links or export your bookmarks whenever you like.</p></div><SignIn>Start your shelf</SignIn></section>
  </div>
);

export default Welcome;
