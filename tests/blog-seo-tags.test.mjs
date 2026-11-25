import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';

if (typeof React.cache !== 'function') {
  React.cache = (fn) => fn;
}

let buildBlogTagRouteMetadata;
let buildBlogCategoryRouteMetadata;
let buildBlogArticleRouteMetadata;
let buildBlogSitemapEntriesFromData;

before(async () => {
  const blogSeo = await import('../src/lib/server/blog/seo.mjs');
  buildBlogTagRouteMetadata = blogSeo.buildBlogTagRouteMetadata;
  buildBlogCategoryRouteMetadata = blogSeo.buildBlogCategoryRouteMetadata;
  buildBlogArticleRouteMetadata = blogSeo.buildBlogArticleRouteMetadata;
  buildBlogSitemapEntriesFromData = blogSeo.buildBlogSitemapEntriesFromData;
});

describe('Blog SEO tag noindex and sitemap hygiene', () => {
  it('buildBlogTagRouteMetadata marks tag pages noindex, follow even when configured with posts', () => {
    const metadata = buildBlogTagRouteMetadata(
      {
        availability: { isConfigured: true },
        tag: { name: 'Kewell FC Mobile 27', slug: 'kewell-fc-mobile-27' },
        posts: [{ title: 'Kewell Review', coverImage: '/assets/images/kewell.webp' }]
      },
      { tagSlug: 'kewell-fc-mobile-27', page: 1 }
    );

    assert.deepEqual(metadata.robots, { index: false, follow: true });
    assert.equal(metadata.alternates?.canonical, '/blogs/tag/kewell-fc-mobile-27');
  });

  it('category and article metadata remain indexable when configured', () => {
    const categoryMeta = buildBlogCategoryRouteMetadata(
      {
        availability: { isConfigured: true },
        category: { name: 'Reviews', slug: 'reviews' },
        posts: [{ title: 'Kewell Review' }]
      },
      { categorySlug: 'reviews', page: 1 }
    );
    assert.deepEqual(categoryMeta.robots, { index: true, follow: true });

    const articleMeta = buildBlogArticleRouteMetadata(
      {
        availability: { isConfigured: true },
        post: {
          title: 'Kewell Review',
          slug: 'kewell-review',
          category: { name: 'Reviews', slug: 'reviews' },
          tags: [{ name: 'Kewell FC Mobile 27', slug: 'kewell-fc-mobile-27' }]
        }
      },
      { categorySlug: 'reviews', slug: 'kewell-review' }
    );
    assert.deepEqual(articleMeta.robots, { index: true, follow: true });
  });

  it('buildBlogSitemapEntriesFromData excludes /blogs/tag/* and redeem-codes entries', () => {
    const entries = buildBlogSitemapEntriesFromData({
      categories: [
        { slug: 'reviews' },
        { slug: 'redeem-codes' }
      ],
      posts: [
        {
          slug: 'kewell-review',
          category: { slug: 'reviews' },
          tags: [{ slug: 'kewell-fc-mobile-27' }, { slug: 'best-lw-fc-mobile' }],
          updatedAt: '2026-11-20T00:00:00Z'
        },
        {
          slug: 'fc-mobile-redeem-codes-today',
          category: { slug: 'redeem-codes' },
          tags: [{ slug: 'fc-mobile-codes' }],
          updatedAt: '2026-11-20T00:00:00Z'
        }
      ]
    });

    const urls = entries.map((entry) => entry.url);
    assert.ok(urls.some((url) => url.endsWith('/blogs')));
    assert.ok(urls.some((url) => url.endsWith('/blogs/reviews')));
    assert.ok(urls.some((url) => url.endsWith('/blogs/reviews/kewell-review')));
    assert.ok(!urls.some((url) => url.includes('/blogs/tag/')), 'tag archive URLs must be excluded from sitemap');
    assert.ok(!urls.some((url) => url.includes('/redeem-codes')), 'redeem-codes category/posts must stay excluded');
  });
});
