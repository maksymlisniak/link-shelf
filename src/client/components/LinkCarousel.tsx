import LinkItem from "./LinkItem";

export type LinkCard = {
  id: number;
  url: string;
  title: string;
  host: string;
  description: string | null;
  image: string | null;
  createdAt: string;
  scrapeStatus?: string;
  enrichmentStatus?: string | null;
  aiSummary?: string | null;
  aiKeyPoints?: string[] | null;
  readingMinutes?: number | null;
  tags?: string[];
};

type LinkCarouselProps = {
  items: LinkCard[];
  onDelete: (item: LinkCard) => void;
};

const LinkCarousel = ({ items, onDelete }: LinkCarouselProps) => (
  <div className="link-grid">
    {items.map((item, index) => (
      <LinkItem
        key={item.id}
        {...item}
        lazy={index >= 3}
        onDelete={() => onDelete(item)}
      />
    ))}
  </div>
);

export default LinkCarousel;
