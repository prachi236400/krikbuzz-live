import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import type { MatchInningsSummary } from '../../client/src/types.js';

const clientRequire = createRequire(path.resolve(process.cwd(), '../client/package.json'));
const React = clientRequire('react') as {
  createElement: (component: unknown, props: Record<string, unknown>) => unknown;
};
const { renderToStaticMarkup } = clientRequire('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};
Object.assign(globalThis, { React: clientRequire('react') });
const { InningsSummaryPanel } = await import(
  pathToFileURL(path.resolve(process.cwd(), '../client/src/components/InningsSummaryPanel.tsx')).href
);

const readySummary: MatchInningsSummary = {
  id: 'summary-1',
  matchId: 'demo',
  cycle: 1,
  innings: 1,
  battingTeam: 'Mumbai Mavericks',
  bowlingTeam: 'Bengaluru Blazers',
  runs: 12,
  wickets: 0,
  legalBalls: 6,
  overs: '1.0',
  topBatter: { name: 'A. Sharma', runs: 12, balls: 6 },
  topBowler: { name: 'V. Nair', wickets: 0, runsConceded: 12, legalBalls: 6 },
  turningPoint: {
    ballLabel: '1.3',
    batter: 'A. Sharma',
    bowler: 'V. Nair',
    totalRuns: 6,
    isWicket: false,
    dismissal: null,
    inningsRuns: 12,
    inningsWickets: 0,
  },
  status: 'ready',
  highlights: ['Score highlight', 'Batter highlight', 'Bowler and turning point highlight'],
  errorMessage: null,
  createdAt: null,
  updatedAt: null,
};

function render(props: {
  summaries: MatchInningsSummary[];
  loading: boolean;
  error: string | null;
}): string {
  return renderToStaticMarkup(React.createElement(InningsSummaryPanel, props));
}

describe('innings summary frontend display', () => {
  it('renders exactly three highlights with stored scorecard facts', () => {
    const markup = render({ summaries: [readySummary], loading: false, error: null });
    assert.equal((markup.match(/Highlight [123]/g) ?? []).length, 3);
    assert.match(markup, /12\/0/);
    assert.match(markup, /A\. Sharma/);
    assert.match(markup, /V\. Nair/);
    assert.match(markup, /Key ball/);
    assert.match(markup, /turning point highlight/i);
  });

  it('shows loading, unavailable and error states without substituting generated copy', () => {
    const loading = render({ summaries: [], loading: true, error: null });
    assert.match(loading, /Loading innings summaries/);

    const unavailable = render({
      summaries: [{ ...readySummary, status: 'unavailable', highlights: [] }],
      loading: false,
      error: null,
    });
    assert.match(unavailable, /AI highlights are unavailable/);
    assert.doesNotMatch(unavailable, /Highlight [123]/);

    const failure = render({
      summaries: [{ ...readySummary, status: 'failed', highlights: [], errorMessage: 'Summary failed.' }],
      loading: false,
      error: null,
    });
    assert.match(failure, /Summary failed\./);

    const requestError = render({
      summaries: [],
      loading: false,
      error: 'Could not load innings summaries.',
    });
    assert.match(requestError, /Could not load innings summaries/);
  });
});
