import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BarChart, LineChart } from './Chart.tsx';
import { highlightProps, useHighlighter } from './highlight.tsx';

afterEach(cleanup);

function Linked() {
  const highlighter = useHighlighter();
  return (
    <ul>
      {['a', 'b'].map((key) => (
        <li key={key} data-testid={key} {...highlightProps(highlighter, key)}>
          {key}
        </li>
      ))}
    </ul>
  );
}

const state = (id: string) => screen.getByTestId(id).dataset.highlight;

describe('linked highlighting', () => {
  it('pointing highlights the one, dims the rest, and leaving lets go', () => {
    render(<Linked />);
    expect(state('a')).toBeUndefined();
    fireEvent.pointerEnter(screen.getByTestId('a'), { pointerType: 'mouse' });
    expect([state('a'), state('b')]).toEqual(['on', 'off']);
    fireEvent.pointerLeave(screen.getByTestId('a'), { pointerType: 'mouse' });
    expect(state('a')).toBeUndefined();
  });

  it('a click pins it, and a second click lets go; a touch never hovers', () => {
    render(<Linked />);
    fireEvent.pointerEnter(screen.getByTestId('b'), { pointerType: 'touch' });
    expect(state('b')).toBeUndefined();
    fireEvent.click(screen.getByTestId('b'));
    expect([state('a'), state('b')]).toEqual(['off', 'on']);
    fireEvent.click(screen.getByTestId('b'));
    expect(state('b')).toBeUndefined();
  });

  it('focusing a link inside highlights it from the keyboard', () => {
    render(<Linked />);
    fireEvent.focus(screen.getByTestId('a'));
    expect(state('a')).toBe('on');
    fireEvent.blur(screen.getByTestId('a'));
    expect(state('a')).toBeUndefined();
  });
});

describe('charts', () => {
  const series = [
    { name: 'Page views', values: [1, 2], tone: 'primary' as const },
    { name: 'Requests', values: [3, 4], tone: 'secondary' as const },
  ];
  const starts = [Date.UTC(2026, 10, 20), Date.UTC(2026, 10, 21)];

  it('pointing at a bar highlights its series in the legend', () => {
    render(<BarChart series={series} starts={starts} bucket="day" label="Views" />);
    const requestBar = screen
      .getAllByTestId('chart-bar')
      .find((bar) => bar.dataset.series === 'Requests')!;
    fireEvent.pointerEnter(requestBar, { pointerType: 'mouse' });
    const legend = screen.getAllByTestId('chart-legend-item');
    expect(legend.map((item) => item.dataset.highlight)).toEqual(['off', 'on']);
    const bars = screen.getAllByTestId('chart-bar');
    expect(bars.filter((bar) => bar.dataset.highlight === 'on')).toHaveLength(2);
  });

  it('clicking a legend item highlights its line', () => {
    render(<LineChart series={series} starts={starts} bucket="day" label="Views" />);
    fireEvent.click(screen.getAllByTestId('chart-legend-item')[0]!);
    expect(screen.getAllByTestId('chart-series').map((s) => s.dataset.highlight)).toEqual([
      'on',
      'off',
    ]);
  });
});
