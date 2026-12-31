import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRank, RANK_COLORS, RANK_SPRITES } from '../app/components/player-detail-utils.js';
import { RANK_ICON_URLS } from '../app/components/image-asset-urls.js';

test('parseRank accepts ranks 0 through 6 and clamps out-of-range values', () => {
  assert.equal(parseRank(0), 0);
  assert.equal(parseRank(5), 5);
  assert.equal(parseRank(6), 6);
  assert.equal(parseRank('6'), 6);
  assert.equal(parseRank(7), 6);
  assert.equal(parseRank(-1), 0);
  assert.equal(parseRank('invalid'), 0);
});

test('Rank 6 color, animated sprite, and static icon URL are registered', () => {
  assert.ok(RANK_COLORS[6]);
  assert.equal(RANK_SPRITES[6], 'https://images.zenithfcm.com/elite_rank_animation.png');
  assert.equal(RANK_ICON_URLS[6], 'https://images.zenithfcm.com/elite_icon_rank.png');
});
