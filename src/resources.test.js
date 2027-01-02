import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  filterResources,
  getTag,
  resourceArticles,
  resourceTags,
  searchText,
  usedTags,
} from './resources.js';

describe('resource catalog', () => {
  it('keeps owner tag ids with Chinese and English labels', () => {
    const needed = [
      ['test-technique', '考試技巧', 'Test technique'],
      ['left-right-feet', '左腳右腳', 'Left and right feet'],
      ['stopping', '停車', 'Stopping'],
      ['rear-brake', '尾掣', 'Rear brake'],
      ['figure-eight', '打8字', 'Figure-of-eight'],
      ['congestion', '塞車', 'Congestion'],
    ];
    for (const [id, zh, en] of needed) {
      const tag = getTag(id);
      assert.equal(tag?.zh, zh);
      assert.equal(tag?.en, en);
    }
    assert.equal(new Set(resourceTags.map((tag) => tag.id)).size, resourceTags.length);
  });

  it('only lists published articles and does not include the left/right foot draft', () => {
    assert.equal(resourceArticles.length, 1);
    assert.equal(resourceArticles[0].id, 'learner-riding-hours');
    assert.equal(
      resourceArticles.some((article) => article.tags.includes('left-right-feet')),
      false
    );
  });

  it('only uses tags that exist in the catalog', () => {
    for (const article of resourceArticles) {
      for (const id of article.tags) {
        assert.ok(getTag(id), `unknown tag ${id} on ${article.id}`);
      }
    }
  });
});

describe('resource search', () => {
  it('matches Chinese by substring with no spaces', () => {
    const matches = filterResources({ q: '學禁' });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, 'learner-riding-hours');
  });

  it('matches English titles case-insensitively', () => {
    const matches = filterResources({ q: 'LEARNER RIDING' });
    assert.equal(matches.length, 1);
  });

  it('matches tag labels in both languages', () => {
    assert.equal(filterResources({ q: '學牌' }).length, 1);
    assert.equal(filterResources({ q: "learner's licence" }).length, 1);
  });

  it('filters by stable tag id', () => {
    assert.equal(filterResources({ tag: 'learner-hours' }).length, 1);
    assert.equal(filterResources({ tag: 'test-technique' }).length, 0);
    assert.equal(filterResources({ q: '學禁', tag: 'congestion' }).length, 0);
  });

  it('returns nothing for an unrelated keyword', () => {
    assert.equal(filterResources({ q: '打8字' }).length, 0);
    assert.equal(filterResources({ q: '塞車' }).length, 0);
  });

  it('indexes titles, summaries and tags for later articles', () => {
    const haystack = searchText(resourceArticles[0]);
    assert.match(haystack, /學禁時間/);
    assert.match(haystack, /Learner riding hours/);
    assert.match(haystack, /學牌/);
  });

  it('exposes only tags that appear on published articles as used tags', () => {
    const ids = usedTags().map((tag) => tag.id);
    assert.deepEqual(ids, ['learner-hours', 'learner-licence']);
  });
});
