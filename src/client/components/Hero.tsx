const Hero = ({ onAdd }: { onAdd: () => void }) => (
  <section className="hero min-h-[50vh] bg-base-200">
    <div className="hero-content py-16 text-center">
      <div className="max-w-md">
        <h1 className="text-5xl font-bold">Your links, all in one place</h1>
        <p className="py-6">
          Save interesting links to your shelf and find them again whenever you
          need them.
        </p>
        <button className="btn btn-primary" type="button" onClick={onAdd}>
          Save a new link
        </button>
      </div>
    </div>
  </section>
);

export default Hero;
