import core from '../assets/station-core.js';
import {setTimeout as wait} from 'node:timers/promises';

export function shanghai(now = Date.now()) {
  const local = new Date(now + 8 * 3600e3);
  return {date: local.toISOString().slice(0, 10), hour: local.getUTCHours()};
}

const count = data => data.sections.reduce((n, section) => n + section.items.length, 0);

export function checkEdition(data, date, previous = []) {
  if (!core.validSnapshot(data, date)) throw new Error('Missing or invalid edition for ' + date);
  for (const old of previous.filter(item => core.validSnapshot(item))) {
    if (old.date > date || (old.date === date && (count(old) > count(data) ||
        (Number.isFinite(Date.parse(old.generatedAt)) &&
         !(Date.parse(data.generatedAt) >= Date.parse(old.generatedAt)))))) {
      throw new Error('Refusing regression from ' + old.date + ' (' + count(old) + ' items)');
    }
  }
  return data;
}

export async function retry(operation, delays = [3000, 9000], sleep = wait) {
  for (let i = 0; ; i++) {
    try { return await operation(); }
    catch (error) {
      console.warn('::warning::' + error.message);
      if (i >= delays.length) throw error;
      await sleep(delays[i]);
    }
  }
}

export function fallbackNeeded(latest, now = Date.now()) {
  const {date, hour} = shanghai(now);
  return hour >= 8 && !core.validSnapshot(latest, date);
}
