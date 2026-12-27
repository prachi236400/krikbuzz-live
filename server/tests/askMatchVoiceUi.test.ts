import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const clientRequire = createRequire(path.resolve(process.cwd(), '../client/package.json'));
const React = clientRequire('react') as {
  createElement: (component: unknown, props: Record<string, unknown>) => unknown;
};
const { renderToStaticMarkup } = clientRequire('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};
Object.assign(globalThis, { React: clientRequire('react') });
const { AskMatchPanel } = await import(
  pathToFileURL(path.resolve(process.cwd(), '../client/src/components/AskMatchPanel.tsx')).href
);

describe('Ask the Match voice assistant UI', () => {
  it('preserves text questions and explains when browser voice input is unsupported', () => {
    const markup = renderToStaticMarkup(
      React.createElement(AskMatchPanel, { matchId: 'demo' })
    );

    assert.match(markup, /Ask a question about the match/);
    assert.match(markup, /Start listening/);
    assert.match(markup, /Voice input is not supported in this browser/);
    assert.match(markup, />Ask</);
    assert.match(markup, /Strictly grounded in stored MongoDB match stats/);
  });
});
