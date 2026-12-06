type LinkItemProps = {
  title: string;
  host: string;
  description: string;
  image: string;
};

const LinkItem = ({
  title,
  host,
  description,
  image,
}: LinkItemProps) => (
  <div className="carousel-item">
    <article className="card w-80 overflow-hidden bg-base-100 shadow-sm">
      <figure className="h-44">
        <img className="h-full w-full object-cover" src={image} alt={title} />
      </figure>
      <div className="card-body gap-2">
        <p className="text-sm text-base-content/60">{host}</p>
        <h2 className="card-title">{title}</h2>
        <p>{description}</p>
      </div>
    </article>
  </div>
);

export default LinkItem;
