import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import LinkItem from "./LinkItem";

export type LinkCard = {
  id: number;
  url: string;
  title: string;
  host: string;
  description: string | null;
  image: string | null;
};

type LinkCarouselProps = { items: LinkCard[]; onDelete: (item: LinkCard) => void };

const LinkCarousel = ({ items, onDelete }: LinkCarouselProps) => {
  const carouselRef = useRef<HTMLDivElement>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);

  useEffect(() => {
    const carousel = carouselRef.current;
    if (!carousel) return;
    const update = () => {
      setCanGoBack(carousel.scrollLeft > 1);
      setCanGoForward(carousel.scrollLeft + carousel.clientWidth < carousel.scrollWidth - 1);
    };
    const observer = new ResizeObserver(update);
    observer.observe(carousel);
    Array.from(carousel.children).forEach((child) => observer.observe(child));
    carousel.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      carousel.removeEventListener("scroll", update);
    };
  }, [items]);

  const scroll = (direction: -1 | 1) => {
    const carousel = carouselRef.current;
    if (!carousel) return;
    const item = carousel.firstElementChild as HTMLElement | null;
    const gap = parseFloat(getComputedStyle(carousel).columnGap) || 0;
    carousel.scrollBy({ left: direction * ((item?.offsetWidth ?? carousel.clientWidth) + gap), behavior: "smooth" });
  };

  return (
    <div className="relative w-full">
      <div ref={carouselRef} className="carousel carousel-end w-full gap-4 rounded-box p-1">
        {items.map((item) => <LinkItem key={item.id} {...item} onDelete={() => onDelete(item)} />)}
      </div>
      {canGoBack && <button type="button" className="btn btn-circle absolute left-3 top-1/2 -translate-y-1/2" aria-label="Previous links" onClick={() => scroll(-1)}><ChevronLeft aria-hidden="true" /></button>}
      {canGoForward && <button type="button" className="btn btn-circle absolute right-3 top-1/2 -translate-y-1/2" aria-label="Next links" onClick={() => scroll(1)}><ChevronRight aria-hidden="true" /></button>}
    </div>
  );
};

export default LinkCarousel;
