import { useCallback, useEffect, useRef, useState } from 'react';
import MediaCard from './MediaCard';
import { KEY, useRemoteKeys } from '../hooks/useRemoteKeys';
import { scrollIntoView } from '../lib/scroll';

interface Media {
  id: number;
  title: string;
  posterUrl?: string;
  backdropUrl?: string;
  releaseYear?: number;
  voteAverage?: number;
  overview?: string;
  type: 'movie' | 'series';
}

interface Props {
  title: string;
  items: Media[];
  rowFocused: boolean;
  onSelect: (media: Media) => void;
  onPreview?: (media: Media) => void;
  onUp?: () => void;
  onDown?: () => void;
}

export default function MediaRow({ title, items, rowFocused, onSelect, onPreview, onUp, onDown }: Props) {
  const [focusedIdx, setFocusedIdx] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Scroll focused card into view
  useEffect(() => {
    if (!rowFocused || !scrollRef.current) return;
    const cards = scrollRef.current.querySelectorAll<HTMLElement>('[data-card]');
    scrollIntoView(cards[focusedIdx], { behavior: 'smooth', block: 'nearest', inline: 'center' });
  }, [focusedIdx, rowFocused]);

  // Notify parent of preview change when row is focused
  useEffect(() => {
    if (rowFocused && items[focusedIdx] && onPreview) {
      onPreview(items[focusedIdx]);
    }
  }, [focusedIdx, rowFocused]);

  useRemoteKeys(
    (e) => {
      if (!rowFocused) return;
      if (e.keyCode === KEY.LEFT) {
        e.preventDefault();
        setFocusedIdx((i) => Math.max(0, i - 1));
      } else if (e.keyCode === KEY.RIGHT) {
        e.preventDefault();
        setFocusedIdx((i) => Math.min(items.length - 1, i + 1));
      } else if (e.keyCode === KEY.UP) {
        e.preventDefault();
        onUp?.();
      } else if (e.keyCode === KEY.DOWN) {
        e.preventDefault();
        onDown?.();
      } else if (e.keyCode === KEY.OK) {
        e.preventDefault();
        onSelect(items[focusedIdx]);
      }
    },
    [rowFocused, focusedIdx, items, onUp, onDown],
  );

  return (
    <div style={{ marginBottom: '1.2rem' }}>
      <h2 style={{
        fontSize: '0.85rem',
        fontWeight: 700,
        marginBottom: '0.5rem',
        paddingLeft: '3rem',
        color: rowFocused ? '#fff' : 'rgba(255,255,255,0.5)',
        letterSpacing: '0.04em',
        transition: 'color 0.2s',
      }}>
        {title}
      </h2>
      <div
        ref={scrollRef}
        style={{
          display: 'flex',
          paddingLeft: '3rem',
          paddingRight: '3rem',
          overflowX: 'auto',
          paddingTop: '0.4rem',
          paddingBottom: '0.5rem',
        }}
      >
        {items.map((media, idx) => (
          <CardWrap
            key={media.id}
            media={media}
            idx={idx}
            focused={rowFocused && focusedIdx === idx}
            setFocusedIdx={setFocusedIdx}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
}

/** Wrapper qui isole les callbacks par carte → permet à MediaCard.memo() de skipper les re-renders. */
function CardWrap({ media, idx, focused, setFocusedIdx, onSelect }: {
  media: Media;
  idx: number;
  focused: boolean;
  setFocusedIdx: (idx: number) => void;
  onSelect: (media: Media) => void;
}) {
  const handleFocus = useCallback(() => setFocusedIdx(idx), [setFocusedIdx, idx]);
  const handleSelect = useCallback(() => onSelect(media), [onSelect, media]);
  return (
    <div data-card style={{ marginLeft: idx > 0 ? '0.5rem' : 0 }}>
      <MediaCard media={media} focused={focused} onFocus={handleFocus} onSelect={handleSelect} />
    </div>
  );
}
