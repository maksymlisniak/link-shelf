import { SignInButton } from "@clerk/react";
import {
  ArrowDown,
  ArrowRight,
  Bookmark,
  Check,
  Search,
  Sparkles,
} from "lucide-react";
import "./Welcome.css";

const SignIn = ({ children }: { children: React.ReactNode }) => (
  <SignInButton mode="modal">
    <button type="button" className="landing-cta">
      {children}
      <ArrowRight size={17} aria-hidden="true" />
    </button>
  </SignInButton>
);

const Welcome = () => (
  <div className="landing">
    <section className="landing-hero" aria-labelledby="landing-title">
      <div className="landing-hero-copy">
        <p className="landing-eyebrow">
          <span /> A little space for big ideas
        </p>
        <h1 id="landing-title">
          For everything
          <br />
          <em>worth coming back to.</em>
        </h1>
        <p className="landing-lede">
          The article you couldn’t finish. The idea you don’t want to lose. Save
          the links that spark your curiosity and find your way back when the
          time is right.
        </p>
        <div className="landing-actions">
          <SignIn>Start your collection</SignIn>
          <a href="#how-it-works">
            Explore how it works <ArrowDown size={15} aria-hidden="true" />
          </a>
        </div>
        <p className="landing-aside">
          <Check size={14} aria-hidden="true" /> Your personal library, private
          by default
        </p>
      </div>
      <div
        className="landing-preview"
        aria-label="Example of a saved page with an AI summary"
      >
        <div className="preview-top">
          <span>
            <Bookmark size={15} aria-hidden="true" /> Your library
          </span>
          <span className="preview-label">A little inspiration</span>
        </div>
        <div className="preview-paper">
          <div className="preview-paper-top">
            <span>AN IDEA TO KEEP</span>
            <Bookmark size={16} aria-hidden="true" />
          </div>
          <div className="preview-illustration" aria-hidden="true">
            <div className="preview-orbit preview-orbit-one" />
            <div className="preview-orbit preview-orbit-two" />
            <div className="preview-sun" />
            <span>
              Make room
              <br />
              for wonder.
            </span>
          </div>
          <div className="preview-content">
            <p className="preview-source">
              EXAMPLE.COM <span>·</span> 5 MIN READ
            </p>
            <h2>The art of paying attention</h2>
            <p>
              A little reminder to notice more, slow down, and make space for
              the ideas around you.
            </p>
            <div className="preview-tags">
              <span>Creativity</span>
              <span>Inspiration</span>
            </div>
          </div>
        </div>
        <div className="preview-note">
          <Sparkles size={16} aria-hidden="true" />
          <span>
            <strong>More than a bookmark</strong>
            <small>
              Page details and a helpful summary, ready when you return.
            </small>
          </span>
        </div>
      </div>
    </section>
    <section
      className="landing-story"
      id="how-it-works"
      aria-labelledby="story-title"
    >
      <div className="story-heading">
        <p className="landing-eyebrow">A simple ritual</p>
        <h2 id="story-title">
          Save the spark.
          <br />
          <em>Find it again.</em>
        </h2>
        <p>
          Ideas are easy to lose in a sea of tabs. Give the interesting ones a
          place of their own.
        </p>
      </div>
      <div className="story-steps">
        <article>
          <span>01</span>
          <div>
            <h3>Keep what catches your eye</h3>
            <p>
              Paste a link to save an article, website, or idea to your private
              library.
            </p>
          </div>
        </article>
        <article>
          <span>02</span>
          <div>
            <h3>Let the details come together</h3>
            <p>
              Page details, an AI summary, key points, and tags are prepared in
              the background when available.
            </p>
          </div>
        </article>
        <article>
          <span>03</span>
          <div>
            <h3>Pick up the thread</h3>
            <p>
              Search your links and their details, then return to the original
              page when you’re ready.
            </p>
          </div>
        </article>
      </div>
    </section>
    <section className="landing-bottom">
      <div>
        <p className="landing-eyebrow">
          <Search size={14} aria-hidden="true" /> Made for the curious
        </p>
        <h2>
          Make space for
          <br />
          <em>what matters to you.</em>
        </h2>
        <p>
          Keep your discoveries private, share individual links, or export your
          bookmarks whenever you like.
        </p>
      </div>
      <SignIn>Start your collection</SignIn>
    </section>
  </div>
);

export default Welcome;
