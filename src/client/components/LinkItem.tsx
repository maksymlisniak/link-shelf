type LinkItemProps = {
  title: string;
  url: string;
  host: string;
  description: string | null;
  image: string | null;
  onDelete: () => void;
};

const LinkItem = ({
  title,
  url,
  host,
  description,
  image,
  onDelete,
}: LinkItemProps) => (
  <div className="carousel-item">
    <article className="card w-80 overflow-hidden bg-base-100 shadow-sm">
      {image && <figure className="h-44">
        <img className="h-full w-full object-cover" src={image} alt={title} />
      </figure>}
      <div className="card-body gap-2">
        <p className="text-sm text-base-content/60">{host}</p>
        <h2 className="card-title"><a className="link link-hover" href={url} target="_blank" rel="noopener noreferrer">{title}</a></h2>
        {description && <p>{description}</p>}
        <div className="card-actions justify-end mt-4">
          <button type="button" className="btn btn-sm btn-outline btn-error" onClick={onDelete} aria-label={`Delete ${title}`}>Delete</button>
        </div>
      </div>
    </article>
  </div>
);

export default LinkItem;
