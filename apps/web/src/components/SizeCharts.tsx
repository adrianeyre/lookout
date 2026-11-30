import type { ReactNode } from 'react';
import { highlightProps, useHighlight, type Highlighter } from './highlight.tsx';

export interface SizeBar {
  /** What it is, such as "Server disc". */
  label: ReactNode;
  /** Said to screen readers in place of `label`, when that is not plain text. */
  name: string;
  value: number;
  /** The figure shown beside the bar. */
  text: string;
  tone: 'total' | 'parent' | 'self';
}

/**
 * A few sizes compared as horizontal bars on one scale, the first the largest: the disc or
 * memory in all, then what holds the item, then the item itself.
 */
export function SizeBars({ bars, testId }: { bars: readonly SizeBar[]; testId?: string }) {
  const max = Math.max(1, ...bars.map((b) => b.value));
  const highlighter = useHighlight();
  return (
    <ul className="size-bars" data-testid={testId}>
      {bars.map((bar) => {
        const percent = Math.min(100, (bar.value / max) * 100);
        return (
          <li
            key={bar.name}
            className={`size-bars__row size-bars__row--${bar.tone} hl`}
            {...highlightProps(highlighter, `bar:${bar.name}`)}
          >
            <span className="size-bars__label">{bar.label}</span>
            <span
              className="size-bars__track"
              role="img"
              aria-label={`${bar.name}: ${bar.text}`}
              data-testid="size-bar"
            >
              <span
                className="size-bars__fill"
                // Something, however small, is never drawn as nothing.
                style={{ inlineSize: bar.value > 0 ? `max(2px, ${percent}%)` : '0' }}
              />
            </span>
            <span className="size-bars__value">{bar.text}</span>
          </li>
        );
      })}
    </ul>
  );
}

export interface PieSlice {
  key: string;
  value: number;
}

/** How many slices a pie shows, the rest together as one: more cannot be told apart. */
export const PIE_SLICES = 6;

/** The path of one slice, from `start` to `end` (fractions of the circle), clockwise from the top. */
export function slicePath(start: number, end: number, radius = 50): string {
  if (end - start >= 0.9999) {
    return `M ${radius} 0 A ${radius} ${radius} 0 1 1 ${radius - 0.01} 0 Z`;
  }
  const point = (fraction: number) => {
    const angle = fraction * 2 * Math.PI - Math.PI / 2;
    return `${(radius + radius * Math.cos(angle)).toFixed(3)} ${(radius + radius * Math.sin(angle)).toFixed(3)}`;
  };
  const large = end - start > 0.5 ? 1 : 0;
  return `M ${radius} ${radius} L ${point(start)} A ${radius} ${radius} 0 ${large} 1 ${point(end)} Z`;
}

/**
 * A pie of shares, largest first from the top, each slice coloured by its place
 * (`pie__slice--1` …), and "other" (`pie__slice--other`) for the rest. Its legend is drawn
 * by the caller, which uses the same classes for the swatches.
 */
export function PieChart({
  slices,
  label,
  testId,
  highlighter,
}: {
  slices: readonly (PieSlice & { other?: boolean })[];
  label: string;
  testId?: string;
  /** Links each slice to the text with the same key (its folder in the list). */
  highlighter?: Highlighter;
}) {
  const total = slices.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  if (total <= 0) return null;
  // Where each slice starts and ends, as fractions of the circle.
  const ends = slices.map((_, index) =>
    slices.slice(0, index + 1).reduce((sum, s) => sum + Math.max(0, s.value) / total, 0),
  );
  return (
    <svg className="pie" viewBox="0 0 100 100" role="img" aria-label={label} data-testid={testId}>
      {slices.map((slice, index) => (
        <path
          key={slice.key}
          d={slicePath(index === 0 ? 0 : ends[index - 1]!, ends[index]!)}
          className={`pie__slice ${slice.other ? 'pie__slice--other' : `pie__slice--${index + 1}`}`}
          data-testid="pie-slice"
          data-key={slice.key}
          {...(highlighter ? highlightProps(highlighter, slice.key) : {})}
        />
      ))}
    </svg>
  );
}
