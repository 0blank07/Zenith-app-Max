import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeHtmlEntities,
  detectAntiBotChallenge,
  parseRenderzPlayerHtml,
  parseArgs,
  escapeCsvCell,
  buildSummary
} from './scrape-renderz-events.mjs';
import { validatePreviewPayload, normalizeEventName } from './apply-renderz-events.mjs';

const SAMPLE_HTML = `
<!doctype html>
<html>
<head>
  <title>Petr &#268;ech 124 OVR GK - Icons | FC Mobile | RenderZ</title>
  <link rel="canonical" href="https://renderz.app/player/30925104-cech" />
</head>
<body>
  <div class="relative z-0 flex flex-col items-center justify-center gap-10 pt-16">
    <!--[0--><span class="absolute top-0 flex min-h-12 w-full cursor-default items-center justify-center rounded-t-lg border-b bg-surface-600/50 px-3 py-1.5 text-center text-[12px] leading-4 text-foreground/60"><span>Winter Wonders 27 Premium Icon Player</span></span><!--]-->
    <div data-player-card="" class="player-card player-card-fm23 card-size-lg winterwonders27_icon_h svelte-18e1q9p"></div>
  </div>
  <script>
    const data = { position:"GK", source:"PROGRAM_ICONS", assetId:30925104 };
  </script>
</body>
</html>
`;

test('decodeHtmlEntities decodes named, decimal, and hex entities', () => {
  assert.equal(decodeHtmlEntities('Petr &#268;ech &amp; D&#x27;Angelo &quot;Legend&quot;'), 'Petr Čech & D\'Angelo "Legend"');
});

test('parseRenderzPlayerHtml extracts banner event, source, card style, ovr, and title', () => {
  const result = parseRenderzPlayerHtml(SAMPLE_HTML, '30925104');
  assert.equal(result.ok, true);
  assert.equal(result.status, 'ok');
  assert.equal(result.eventName, 'Winter Wonders 27 Premium Icon Player');
  assert.equal(result.renderzSource, 'PROGRAM_ICONS');
  assert.equal(result.cardUiStyle, 'winterwonders27_icon_h');
  assert.equal(result.renderzOvr, 124);
  assert.equal(result.pageTitle, 'Petr Čech 124 OVR GK - Icons | FC Mobile | RenderZ');
  assert.equal(result.idMismatch, false);
});

test('parseRenderzPlayerHtml flags id mismatch if final URL player id differs', () => {
  const result = parseRenderzPlayerHtml(SAMPLE_HTML, '99999999', 'https://renderz.app/player/30925104-cech');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'id_mismatch');
  assert.equal(result.idMismatch, true);
});

test('parseRenderzPlayerHtml accepts canonical twin when final URL matches requested player id', () => {
  const result = parseRenderzPlayerHtml(SAMPLE_HTML, '30925103', 'https://renderz.app/player/30925103-cech');
  assert.equal(result.ok, true);
  assert.equal(result.status, 'ok');
  assert.equal(result.canonicalId, '30925104');
  assert.equal(result.idMismatch, false);
});

test('parseRenderzPlayerHtml returns banner_not_found when card exists without event banner', () => {
  const html = '<html><head><title>X 124 OVR ST</title></head><body><div data-player-card=""></div></body></html>';
  const result = parseRenderzPlayerHtml(html, '123');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'banner_not_found');
});

test('detectAntiBotChallenge detects Cloudflare turnstile challenge on 403/503', () => {
  assert.equal(detectAntiBotChallenge(403, '<html><title>Just a moment...</title><div class="cf-turnstile"></div></html>'), true);
  assert.equal(detectAntiBotChallenge(200, '<html>cf-turnstile mention in prose</html>'), false);
  assert.equal(detectAntiBotChallenge(404, '<html>Not found</html>'), false);
});

test('escapeCsvCell quotes cells with commas, quotes, or newlines', () => {
  assert.equal(escapeCsvCell('Winter Wonders'), 'Winter Wonders');
  assert.equal(escapeCsvCell('A, "B"\nC'), '"A, ""B""\nC"');
});

test('buildSummary aggregates counts and flags OVR mismatch and long banners', () => {
  const summary = buildSummary([
    { player_id: '1', name: 'A', ovr: 124, renderz_ovr: 124, current_event: 'Icon', renderz_event_name: 'WW27 Icon', status: 'ok', error: '', renderz_url: 'u1' },
    { player_id: '2', name: 'B', ovr: 124, renderz_ovr: 123, current_event: 'Icon', renderz_event_name: 'X'.repeat(90), status: 'ok', error: '', renderz_url: 'u2' },
    { player_id: '3', name: 'C', ovr: 124, renderz_ovr: null, current_event: 'Heroes', renderz_event_name: '', status: 'not_found', error: '404', renderz_url: 'u3' }
  ]);
  assert.equal(summary.total, 3);
  assert.deepEqual(summary.statusCounts, { ok: 2, not_found: 1 });
  assert.equal(summary.distinctCurrentEvents, 2);
  assert.equal(summary.distinctRenderzEvents, 2);
  assert.equal(summary.anomalies.length, 3);
});

test('validatePreviewPayload accepts clean ok rows and rejects bad status/duplicates/empty event', () => {
  const valid = validatePreviewPayload({
    rows: [
      { player_id: '30925104', name: 'Čech', current_event: 'Icon', renderz_event_name: 'Winter Wonders 27 Premium Icon Player', status: 'ok' }
    ]
  });
  assert.equal(valid.length, 1);
  assert.equal(valid[0].player_id, 30925104);
  assert.equal(valid[0].new_event, 'Winter Wonders 27 Premium Icon Player');

  assert.throws(() => validatePreviewPayload({ rows: [{ player_id: '1', status: 'not_found', renderz_event_name: 'X' }] }), /status/);
  assert.throws(() => validatePreviewPayload({ rows: [
    { player_id: '1', status: 'ok', renderz_event_name: 'A' },
    { player_id: '1', status: 'ok', renderz_event_name: 'B' }
  ] }), /Duplicate/);
  assert.throws(() => validatePreviewPayload({ rows: [{ player_id: '1', status: 'ok', renderz_event_name: '   ' }] }), /Empty/);
});

test('parseArgs handles --ovr, --min-ovr/--max-ovr, and rejects invalid ranges', () => {
  const single = parseArgs(['--ovr', '124']);
  assert.equal(single.minOvr, 124);
  assert.equal(single.maxOvr, 124);

  const range = parseArgs(['--min-ovr', '110', '--max-ovr', '123', '--concurrency', '6', '--progress-every', '100']);
  assert.equal(range.minOvr, 110);
  assert.equal(range.maxOvr, 123);
  assert.equal(range.concurrency, 6);
  assert.equal(range.progressEvery, 100);

  assert.throws(() => parseArgs(['--min-ovr', '123', '--max-ovr', '110']), /Invalid OVR range/);
});

test('normalizeEventName strips FC Base disclaimer and converts curly quotes when enabled', () => {
  const rawBase = 'FC Base Gold Player. Base Player Items are subject to change with real-world developments.';
  assert.equal(normalizeEventName(rawBase, { stripBaseDisclaimer: true }), 'FC Base Gold Player');
  assert.equal(normalizeEventName(rawBase, { stripBaseDisclaimer: false }), rawBase);

  assert.equal(
    normalizeEventName('A Nation\u2018s Story 26 Player', { normalizeQuotes: true }),
    "A Nation's Story 26 Player"
  );
  assert.equal(
    normalizeEventName('Road to \u201926 Man of The Match Player', { normalizeQuotes: true }),
    "Road to '26 Man of The Match Player"
  );

  const rawUcl = 'UCL 25 League Phase Player. When the League Phase ends, OVR +2 for players from the top 8 teams, OVR +1 for players from teams ranking between 9 to 24.';
  const rawIcon = 'Icons Player. This Player is one of the best footballers of all time. Base Icons Version.';
  assert.equal(normalizeEventName(rawUcl, { stripPromoSentences: true }), 'UCL 25 League Phase Player');
  assert.equal(normalizeEventName(rawIcon, { stripPromoSentences: true }), 'Icons Player');
  assert.equal(normalizeEventName(rawUcl, { stripPromoSentences: false }), rawUcl);
});

test('validatePreviewPayload supports skipNonOk with cleanup options', () => {
  const { updates, skipped } = validatePreviewPayload(
    {
      rows: [
        { player_id: '10', name: 'A', current_event: 'Base', renderz_event_name: 'FC Base Gold Player. Base Player Items are subject to change with real-world developments.', status: 'ok' },
        { player_id: '20', name: 'Squawkward', current_event: 'Unknown', renderz_event_name: '', status: 'not_found' }
      ]
    },
    { skipNonOk: true, stripBaseDisclaimer: true, normalizeQuotes: true, returnMeta: true }
  );
  assert.equal(skipped, 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].new_event, 'FC Base Gold Player');
});
