import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

const resources = join(process.cwd(), 'src/i18n/resources');
const files = readdirSync(resources).filter((file) => file.endsWith('.json'));
const languages = files.map((file) => ({
  file,
  language: JSON.parse(readFileSync(join(resources, file), 'utf8')).language,
}));

for (const { file, language } of languages) {
  test(`${file} has a complete language name`, () => {
    expect(language?.code, `${file}: language.code`).toBeTruthy();
    expect(language?.name, `${file}: language.name`).toBeTruthy();
    expect(language?.['local-name'], `${file}: language.local-name`).toBeTruthy();
    expect(language?.name.length, `${file}: language.name exceeds 40 characters`).toBeLessThanOrEqual(40);
    expect(language?.['local-name'].length, `${file}: language.local-name exceeds 40 characters`).toBeLessThanOrEqual(40);
  });
}

test('language menu labels are unique', () => {
  const labels = new Map<string, string>();

  for (const { file, language } of languages) {
    if (!language?.name || !language?.['local-name']) continue;

    const label = `${language.name} (${language['local-name']})`;
    expect(labels.has(label), `${file}: duplicate menu label "${label}" also in ${labels.get(label)}`).toBe(false);
    labels.set(label, file);
  }
});
