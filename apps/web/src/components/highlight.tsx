import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';

/**
 * Linked highlighting: a chart's parts (a pie slice, a bar, a line) and the text each stands
 * for (a list row, a legend item, a headline figure) share a key. Pointing at either, or
 * focusing a link inside it, highlights both and dims the rest; clicking pins it, and
 * clicking it again lets go. A touch has no hover, so on a phone a tap pins.
 */
export interface Highlighter {
  /** The key highlighted now, or null. */
  active: string | null;
  enter: (key: string) => void;
  leave: (key: string) => void;
  toggle: (key: string) => void;
}

export interface HighlightProps {
  'data-highlight'?: 'on' | 'off';
  onPointerEnter: (event: PointerEvent) => void;
  onPointerLeave: (event: PointerEvent) => void;
  onFocus: (event: FocusEvent) => void;
  onBlur: (event: FocusEvent) => void;
  onClick: () => void;
}

const HighlightContext = createContext<Highlighter | null>(null);

/** One highlight's state: what is pointed at (or focused), and what was clicked. */
export function useHighlighter(): Highlighter {
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const enter = useCallback((key: string) => setHovered(key), []);
  const leave = useCallback(
    (key: string) => setHovered((current) => (current === key ? null : current)),
    [],
  );
  const toggle = useCallback(
    (key: string) => setPinned((current) => (current === key ? null : key)),
    [],
  );
  return useMemo(
    () => ({ active: hovered ?? pinned, enter, leave, toggle }),
    [hovered, pinned, enter, leave, toggle],
  );
}

/** Everything inside shares one highlight, so a chart and the text around it are linked. */
export function HighlightScope({ children }: { children: ReactNode }) {
  const highlighter = useHighlighter();
  return <HighlightContext.Provider value={highlighter}>{children}</HighlightContext.Provider>;
}

/**
 * The highlight of the nearest HighlightScope, or one of the caller's own when there is
 * none, so a chart links its own parts and legend even on its own.
 */
export function useHighlight(): Highlighter {
  const outer = useContext(HighlightContext);
  const own = useHighlighter();
  return outer ?? own;
}

/** Provides `highlighter` to what is inside, such as a chart drawn by a component. */
export function HighlightProvider({
  highlighter,
  children,
}: {
  highlighter: Highlighter;
  children: ReactNode;
}) {
  return <HighlightContext.Provider value={highlighter}>{children}</HighlightContext.Provider>;
}

/** The props that link an element to `key`: spread them onto it. */
export function highlightProps(highlighter: Highlighter, key: string): HighlightProps {
  const { active } = highlighter;
  return {
    ...(active === null ? {} : { 'data-highlight': active === key ? 'on' : 'off' }),
    // Only a mouse or pen hovers; a touch would leave the highlight stuck on.
    onPointerEnter: (event) => {
      if (event.pointerType !== 'touch') highlighter.enter(key);
    },
    onPointerLeave: (event) => {
      if (event.pointerType !== 'touch') highlighter.leave(key);
    },
    // A link inside (such as a folder's) highlights it from the keyboard too.
    onFocus: () => highlighter.enter(key),
    onBlur: () => highlighter.leave(key),
    onClick: () => highlighter.toggle(key),
  };
}
