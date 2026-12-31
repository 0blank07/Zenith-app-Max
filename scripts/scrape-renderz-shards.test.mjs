import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRenderzShardsHtml, parseArgs, escapeCsvCell } from './scrape-renderz-shards.mjs';
import { validateShardsPreviewPayload } from './apply-renderz-shards.mjs';

const SHARDS_HTML = `
<html>
  <head>
    <title>Petr Čech 124 OVR GK - Icons | FC Mobile | RenderZ</title>
    <link rel="canonical" href="https://renderz.app/player/30925104-cech" />
  </head>
  <body>
    <script>
      const p = {
        auctionable:false,
        auction:{purchasePrice:62215,sellPrice:10000,canPurchase:true,purchaseCurrencyImage:"https://images-v2-unsigned.renderz.app/common_STAR_SHARD_S",sellCurrencyImage:"https://images-v2-unsigned.renderz.app/common_STAR_SHARD_S"},
        added:"2026-12-23T11:40:34"
      };
    </script>
  </body>
</html>
`;

const COINS_ONLY_HTML = `
<html>
  <head><title>Player 120 OVR ST | RenderZ</title></head>
  <body>
    <script>
      const p = {
        auctionable:true,
        auction:{purchasePrice:50000000,sellPrice:45000000,canPurchase:true,purchaseCurrencyImage:"https://images-v2-unsigned.renderz.app/common_COINS",sellCurrencyImage:"https://images-v2-unsigned.renderz.app/common_COINS"}
      };
    </script>
  </body>
</html>
`;

const NO_SHARDS_HTML = `
<html>
  <head>
    <title>Gareth Bale 124 OVR RW - Icons | FC Mobile | RenderZ</title>
    <link rel="canonical" href="https://renderz.app/player/30925120-bale" />
  </head>
  <body>
    <script>const p = { auctionable:false };</script>
  </body>
</html>
`;

test('parseRenderzShardsHtml extracts buy and sell shards when currency is STAR_SHARD_S', () => {
  const res = parseRenderzShardsHtml(SHARDS_HTML, '30925104', 'https://renderz.app/player/30925104-cech');
  assert.equal(res.ok, true);
  assert.equal(res.status, 'has_shards');
  assert.equal(res.shardsBuy, 62215);
  assert.equal(res.shardsSell, 10000);
  assert.equal(res.hasShards, true);
  assert.equal(res.auctionable, false);
  assert.equal(res.canonicalId, '30925104');
  assert.equal(res.renderzOvr, 124);
});

test('parseRenderzShardsHtml ignores non-shard currencies such as coins', () => {
  const res = parseRenderzShardsHtml(COINS_ONLY_HTML, '12345', 'https://renderz.app/player/12345-x');
  assert.equal(res.ok, true);
  assert.equal(res.status, 'no_shards');
  assert.equal(res.shardsBuy, null);
  assert.equal(res.shardsSell, null);
  assert.equal(res.hasShards, false);
});

test('parseRenderzShardsHtml returns no_shards when auction block is absent', () => {
  const res = parseRenderzShardsHtml(NO_SHARDS_HTML, '30925120', 'https://renderz.app/player/30925120-bale');
  assert.equal(res.ok, true);
  assert.equal(res.status, 'no_shards');
  assert.equal(res.shardsBuy, null);
  assert.equal(res.shardsSell, null);
});

test('parseRenderzShardsHtml flags id mismatch on redirected final URL', () => {
  const res = parseRenderzShardsHtml(SHARDS_HTML, '99999999', 'https://renderz.app/player/30925104-cech');
  assert.equal(res.ok, false);
  assert.equal(res.status, 'id_mismatch');
});

test('parseRenderzShardsHtml keeps canonicalId even when final URL differs (tradeable twin)', () => {
  const res = parseRenderzShardsHtml(NO_SHARDS_HTML.replace('30925120-bale', '30925120-bale'), '30925119', 'https://renderz.app/player/30925119-bale');
  assert.equal(res.ok, true);
  assert.equal(res.canonicalId, '30925120');
});

test('parseArgs validates OVR range and collects canonical hints', () => {
  const args = parseArgs(['--min-ovr', '110', '--max-ovr', '124', '--canonical-hints', 'a.json']);
  assert.equal(args.minOvr, 110);
  assert.equal(args.maxOvr, 124);
  assert.equal(args.canonicalHints.length, 1);
  assert.throws(() => parseArgs(['--min-ovr', '124', '--max-ovr', '110']), /Invalid OVR range/);
});

test('escapeCsvCell handles nulls and commas', () => {
  assert.equal(escapeCsvCell(null), '');
  assert.equal(escapeCsvCell('a,b'), '"a,b"');
});

test('validateShardsPreviewPayload keeps only valid has_shards rows and rejects bad numbers/duplicates', () => {
  const { updates, skipped } = validateShardsPreviewPayload({
    rows: [
      { player_id: '30925104', status: 'has_shards', shards_buy: 62215, shards_sell: 10000 },
      { player_id: '30925120', status: 'no_shards', shards_buy: null, shards_sell: null },
      { player_id: '30923801', status: 'not_found', shards_buy: null, shards_sell: null }
    ]
  });
  assert.equal(skipped, 2);
  assert.deepEqual(updates, [{ player_id: 30925104, shards_buy: 62215, shards_sell: 10000 }]);

  assert.throws(() => validateShardsPreviewPayload({
    rows: [
      { player_id: '1', status: 'has_shards', shards_buy: 100, shards_sell: 10 },
      { player_id: '1', status: 'has_shards', shards_buy: 200, shards_sell: 20 }
    ]
  }), /Duplicate/);
  assert.throws(() => validateShardsPreviewPayload({
    rows: [{ player_id: '1', status: 'has_shards', shards_buy: -5, shards_sell: 10 }]
  }), /Invalid shards_buy/);
});
