import test from 'node:test';
import assert from 'node:assert/strict';
import { REDEEM_UI_I18N, getRedeemUiTranslations } from '../src/lib/server/redeem-codes/redeem-ui-i18n.mjs';
import fs from 'node:fs';
import path from 'node:path';

test('E-E-A-T: Localized i18n dictionaries provide Author Byline and Testing Methodology copy', async (t) => {
  const targetLocales = ['en', 'es', 'th', 'ar'];

  for (const locale of targetLocales) {
    await t.test(`Locale '${locale}' contains complete E-E-A-T fields`, () => {
      const trans = getRedeemUiTranslations(locale);
      assert.ok(trans, `Translations must exist for locale ${locale}`);
      
      // Author Byline
      assert.ok(trans.authorName, `authorName must be defined for ${locale}`);
      assert.ok(trans.authorRole, `authorRole must be defined for ${locale}`);
      assert.ok(trans.writtenByLabel, `writtenByLabel must be defined for ${locale}`);
      assert.ok(trans.reviewedByLabel, `reviewedByLabel must be defined for ${locale}`);
      assert.ok(trans.editorialTeamLabel, `editorialTeamLabel must be defined for ${locale}`);
      
      // Testing Methodology
      assert.ok(trans.methodologyTitle, `methodologyTitle must be defined for ${locale}`);
      assert.ok(trans.methodologyIntro, `methodologyIntro must be defined for ${locale}`);
      assert.ok(Array.isArray(trans.methodologyPoints), `methodologyPoints must be an array for ${locale}`);
      assert.ok(trans.methodologyPoints.length >= 3, `methodologyPoints must have at least 3 points for ${locale}`);
      for (const pt of trans.methodologyPoints) {
        assert.ok(pt.title, `methodology point must have title in ${locale}`);
        assert.ok(pt.desc, `methodology point must have desc in ${locale}`);
      }
    });
  }
});

test('E-E-A-T: RedeemCodeHubPage renders visible Author Byline and Testing Methodology', () => {
  const hubPagePath = path.resolve('app/components/redeem/RedeemCodeHubPage.js');
  const content = fs.readFileSync(hubPagePath, 'utf8');

  // Verify Author & Reviewer Byline exists in DOM
  assert.ok(content.includes('authorByline') || content.includes('authorSection') || content.includes('bylineRow'),
    'RedeemCodeHubPage must render a byline row/author section');
  assert.ok(content.includes('authorRole'), 'RedeemCodeHubPage must display authorRole');
  assert.ok(content.includes('editorialTeam') || content.includes('reviewedBy'), 'RedeemCodeHubPage must reference reviewer/editorial team');
  assert.ok(content.includes('/about-us'), 'RedeemCodeHubPage must link reviewer/editorial standards to /about-us');

  // Verify Testing Methodology Card exists in DOM
  assert.ok(content.includes('methodologyCard') || content.includes('testingMethodology') || content.includes('methodologySection'),
    'RedeemCodeHubPage must render a testing methodology card/section');
  assert.ok(content.includes('methodologyTitle'), 'RedeemCodeHubPage must render methodologyTitle');
  assert.ok(content.includes('methodologyPoints'), 'RedeemCodeHubPage must iterate methodologyPoints');
});
