import test from 'node:test';
import assert from 'node:assert/strict';
import { assessTrackedCheckoutBytes } from '../scripts/source-checkout-byte-integrity.mjs';

const rows = (...lines) => lines.join('\0') + '\0';

test('verified LF Git checkout source is accepted', () => {
  const source = rows('i/lf    w/lf    attr/text=auto eol=lf \tpublic/browser.css');
  assert.deepEqual(assessTrackedCheckoutBytes([{ path: 'public/browser.css' }], source),
    { checked: 1, tracked: 1, checkoutConsistent: true });
});

test('a single hidden CRLF in a canonical LF file prevents release-source certification', () => {
  const source = rows('i/lf    w/mixed attr/text=auto eol=lf \tpublic/browser.css');
  assert.throws(() => assessTrackedCheckoutBytes([{ path: 'public/browser.css' }], source),
    /public\/browser\.css.*worktree is mixed.*expected lf/);
});

test('declared Windows CRLF and mixed binary bytes are not normalized or misclassified', () => {
  const source = rows(
    'i/lf    w/crlf  attr/text eol=crlf \tscripts/run.cmd',
    'i/mixed w/mixed attr/-text            \tdesktop/runtime.mjs',
  );
  assert.equal(assessTrackedCheckoutBytes([{ path: 'scripts/run.cmd' }, { path: 'desktop/runtime.mjs' }], source).checked, 2);
});

test('Git-ignored runtime inputs are not silently included in source fingerprints', () => {
  const source = rows('i/lf    w/lf    attr/text=auto eol=lf \tlib/tracked.mjs');
  assert.throws(() => assessTrackedCheckoutBytes([{ path: 'lib/tracked.mjs' }, { path: 'lib/ignored.mjs' }], source),
    /lib\/ignored\.mjs: not tracked/);
});

test('modified or staged source inputs cannot be certified as the current commit', () => {
  const source = rows('i/lf    w/lf    attr/text=auto eol=lf \tlib/tracked.mjs');
  assert.throws(() => assessTrackedCheckoutBytes([{ path: 'lib/tracked.mjs' }], source, 'lib/tracked.mjs\0'),
    /tracked contents differ from HEAD/);
});

test('invalid Git metadata fails closed instead of qualifying an unknown source', () => {
  assert.throws(() => assessTrackedCheckoutBytes([{ path: 'lib/tracked.mjs' }], 'invalid\0'), /Cannot parse Git/);
  assert.throws(() => assessTrackedCheckoutBytes([], ''), /Source inventory is required/);
});
