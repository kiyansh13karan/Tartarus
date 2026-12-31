import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildArtifactDownloadUrl,
  buildDemoSubmission,
  computeOverallVerdict,
  extractFlagsFromText,
  formatToolOutput,
  normalizeToolResults,
  resolveAnalyzerStatus,
  splitLineFlagSegments,
} from './resultHelpers.js';

test('resolveAnalyzerStatus maps all 5 tool statuses cleanly', () => {
  assert.equal(
    resolveAnalyzerStatus({ status: 'ok', output: { analyzer_status: 'found' } }),
    'found',
  );
  assert.equal(
    resolveAnalyzerStatus({ status: 'ok', output: { analyzer_status: 'nothing' } }),
    'nothing',
  );
  assert.equal(
    resolveAnalyzerStatus({ status: 'error', output: { analyzer_status: 'error' } }),
    'error',
  );
  assert.equal(
    resolveAnalyzerStatus({ status: 'error', output: { analyzer_status: 'timeout' } }),
    'timeout',
  );
  assert.equal(
    resolveAnalyzerStatus({ status: 'skipped', output: { analyzer_status: 'skipped' } }),
    'skipped',
  );

  // Heuristic fallbacks when analyzer_status is absent
  assert.equal(
    resolveAnalyzerStatus(
      { status: 'error', summary: 'Command timed out after 60 s' },
      { text: '' },
    ),
    'timeout',
  );
  assert.equal(
    resolveAnalyzerStatus(
      { status: 'ok', files: [] },
      { detectedFlags: ['TARTARUS{abc}'] },
    ),
    'found',
  );
});

test('extractFlagsFromText and splitLineFlagSegments highlight flags without matching plain JSON', () => {
  const sample = '{"key": "val"} 0x6F835 TARTARUS{z1p_4ft3r_13nd} suffix';
  assert.deepEqual(extractFlagsFromText(sample), ['TARTARUS{z1p_4ft3r_13nd}']);

  const segments = splitLineFlagSegments(sample);
  const flagSegs = segments.filter((seg) => seg.isFlag);
  assert.equal(flagSegs.length, 1);
  assert.equal(flagSegs[0].text, 'TARTARUS{z1p_4ft3r_13nd}');
});

test('formatToolOutput extracts numbered lines and flagged line indices', () => {
  const formatted = formatToolOutput({
    summary: 'Scan finished',
    output: {
      analyzer_status: 'found',
      text: 'line one\n0x6F835 TARTARUS{flag_here}\nline three',
    },
  });
  assert.equal(formatted.lineCount, 3);
  assert.ok(formatted.flaggedLineNumbers.has(2));
  assert.ok(!formatted.flaggedLineNumbers.has(1));
  assert.deepEqual(formatted.detectedFlags, ['TARTARUS{flag_here}']);
});

test('demo submissions support standard (all 5 states), 20 tools, and 0 tools', () => {
  const standard = buildDemoSubmission('demo-1', 'standard');
  const standardTools = normalizeToolResults(standard.results);
  const verdict = computeOverallVerdict(standard, standardTools);
  assert.equal(standardTools.length, 9);
  assert.ok(verdict.counts.found >= 1);
  assert.ok(verdict.counts.nothing >= 1);
  assert.ok(verdict.counts.error >= 1);
  assert.ok(verdict.counts.timeout >= 1);
  assert.ok(verdict.counts.skipped >= 1);
  assert.equal(verdict.kind, 'captured');

  const twenty = buildDemoSubmission('demo-20', 'twenty');
  assert.equal(twenty.results.length, 20);

  const empty = buildDemoSubmission('demo-0', 'empty');
  const emptyVerdict = computeOverallVerdict(empty, normalizeToolResults(empty.results));
  assert.equal(empty.results.length, 0);
  assert.equal(emptyVerdict.kind, 'empty');
});

test('buildArtifactDownloadUrl encodes submission ID and path segments safely', () => {
  assert.equal(
    buildArtifactDownloadUrl('sub 1', 'carved/flag file.txt'),
    '/api/submissions/sub%201/files/carved/flag%20file.txt',
  );
});
