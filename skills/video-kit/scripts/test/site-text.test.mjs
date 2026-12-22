import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText } from '../site-text.mjs';

test('site-text: title, description, headings as #, no scripts or styles, repeated lines once', () => {
  const t = pageText(`<html><head><title>Acme &amp; Co</title><meta name="description" content="Books, kept simple"><style>p{color:red}</style></head>
    <body><nav><a>Home</a><a>Pricing</a></nav><h1>Run it <em>all</em></h1><p>One screen.</p><script>var x = "hidden";</script>
    <h2>Proof</h2><div>90+</div><div>90+</div><svg><text>nope</text></svg><p>Tom&#39;s caf&eacute; &mdash; open</p></body></html>`);
  assert.equal(t.title, 'Acme & Co');
  assert.equal(t.description, 'Books, kept simple');
  assert.match(t.text, /^Home\nPricing\n\n# Run it\s+all/);
  assert.match(t.text, /## Proof\n90\+\nTom's caf&eacute; — open/);
  assert.doesNotMatch(t.text, /hidden|nope|color:red/);
  assert.equal((t.text.match(/90\+/g) || []).length, 1);
  assert.ok(t.words > 8);
});

test('site-text: a page drawn by JavaScript gives almost no words', () => {
  assert.ok(pageText('<html><body><div id="root"></div><script src="/app.js"></script></body></html>').words < 80);
});
