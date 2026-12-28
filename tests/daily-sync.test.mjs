import test from 'node:test';
import assert from 'node:assert/strict';
import {checkEdition, fallbackNeeded, retry, shanghai} from '../scripts/daily-sync.mjs';

const date = '2026-12-28';
const edition = {date, generatedAt: date + 'T00:00:00Z', sections: [{label: '新闻',
  items: [1, 2].map(n => ({title: String(n), summary: '', sourceUrl: 'https://example.com/' + n}))}]};
const old = {...edition, date: '2026-12-27'};
test('Shanghai rollover and missed schedule recovery after release', () => {
  assert.equal(shanghai(Date.parse('2026-12-27T16:00Z')).date, date);
  assert.equal(fallbackNeeded(old, Date.parse('2026-12-27T19:56Z')), false);
  assert.equal(fallbackNeeded(old, Date.parse(date + 'T01:10Z')), true);
  assert.equal(fallbackNeeded(edition, Date.parse(date + 'T01:10Z')), false);
});
test('late edition with two items accepted and repeat is stable', async () => {
  let calls = 0;
  const result = await retry(() => checkEdition(++calls === 1 ? null : edition, date, [old]), [0, 0]);
  assert.equal(calls, 2);
  assert.equal(checkEdition(result, date, [edition]), edition);
});
test('persistent upstream failure stops after three calls', async () => {
  let calls = 0;
  await assert.rejects(retry(() => { calls++; throw new Error('HTTP 503'); }, [0, 0]), /503/);
  assert.equal(calls, 3);
});
test('reject stale, empty, older generation, shrinking and future baseline', () => {
  for (const incoming of [old, {...edition, sections: []}, {...edition, generatedAt: '2026-12-27T23:59Z'},
    {...edition, sections: [{label:'新闻', items: edition.sections[0].items.slice(1)}]}]) {
    assert.throws(() => checkEdition(incoming, date, [edition]));
  }
  assert.throws(() => checkEdition(edition, date, [{...edition, date: '2026-12-29'}]));
});
