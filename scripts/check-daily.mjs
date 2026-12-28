import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {checkEdition, fallbackNeeded, retry, shanghai} from './daily-sync.mjs';

const latest = JSON.parse(readFileSync('data/daily-latest.json', 'utf8'));
if (process.argv.includes('--fallback')) {
  console.log('needed=' + fallbackNeeded(latest));
} else {
  checkEdition(latest, shanghai().date);
  if (process.argv.includes('--published')) {
    await retry(async () => {
      const url = 'https://yehloo-ai.github.io/ai-news-station/data/daily-latest.json';
      const response = await fetch(url + '?check=' + Date.now(), {signal: AbortSignal.timeout(10000)});
      if (!response.ok) throw new Error('Pages HTTP ' + response.status);
      const published = await response.json();
      checkEdition(published, shanghai().date, [latest]);
      if (!isDeepStrictEqual(published, latest)) throw new Error('Pages differs from main daily snapshot');
    }, [15000, 30000, 60000, 90000]);
  }
}
