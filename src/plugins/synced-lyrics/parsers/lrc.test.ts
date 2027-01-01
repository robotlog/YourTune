import { test, expect } from '@playwright/test';

import { LRC } from './lrc';

test('empty string', () => {
  const lrc = LRC.parse('');
  expect(lrc).toStrictEqual({ lines: [], tags: [] });
});

test('chorus', () => {
  const lrc = LRC.parse(`\
[00:12.00]Line 1 lyrics
[00:17.20]Line 2 lyrics
[00:21.10][00:45.10]Repeating lyrics (e.g. chorus)
[mm:ss.xx]Last lyrics line\
`);

  expect(lrc).toStrictEqual({
    lines: [
      { duration: 12000, text: '', words: [], time: '00:00:00', timeInMs: 0 },
      {
        duration: 5200,
        text: 'Line 1 lyrics',
        words: [],
        time: '00:12:00',
        timeInMs: 12000,
      },
      {
        duration: 3900,
        text: 'Line 2 lyrics',
        words: [],
        time: '00:17:20',
        timeInMs: 17200,
      },
      {
        duration: 24000,
        text: 'Repeating lyrics (e.g. chorus)',
        words: [],
        time: '00:21:10',
        timeInMs: 21100,
      },
      {
        duration: Infinity,
        text: 'Repeating lyrics (e.g. chorus)',
        words: [],
        time: '00:45:10',
        timeInMs: 45100,
      },
    ],
    tags: [],
  });
});

test('attributes', () => {
  const lrc = LRC.parse(
    `[ar:Chubby Checker oppure  Beatles, The]
[al:Hits Of The 60's - Vol. 2 – Oldies]
[ti:Let's Twist Again]
[au:Written by Kal Mann / Dave Appell, 1961]
[length: 2:23]

[00:12.00]Naku Penda Piya-Naku Taka Piya-Mpenziwe
[00:15.30]Some more lyrics ...`,
  );

  expect(lrc).toStrictEqual({
    lines: [
      { duration: 12000, text: '', words: [], time: '00:00:00', timeInMs: 0 },
      {
        duration: 3300,
        text: 'Naku Penda Piya-Naku Taka Piya-Mpenziwe',
        words: [],
        time: '00:12:00',
        timeInMs: 12000,
      },
      {
        duration: Infinity,
        text: 'Some more lyrics ...',
        words: [],
        time: '00:15:30',
        timeInMs: 15300,
      },
    ],
    tags: [
      { tag: 'ar', value: 'Chubby Checker oppure  Beatles, The' },
      { tag: 'al', value: "Hits Of The 60's - Vol. 2 – Oldies" },
      { tag: 'ti', value: "Let's Twist Again" },
      { tag: 'au', value: 'Written by Kal Mann / Dave Appell, 1961' },
      { tag: 'length', value: '2:23' },
    ],
  });
});

test('karaoke', () => {
  const lrc = LRC.parse(
    '[00:00.00] <00:00.04> When <00:00.16> the <00:00.82> truth <00:01.29> is <00:01.63> found <00:03.09> to <00:03.37> be <00:05.92> lies',
  );

  expect(lrc).toStrictEqual({
    lines: [
      {
        duration: Infinity,
        text: 'When the truth is found to be lies',
        time: '00:00:00',
        timeInMs: 0,
        words: [
          {
            timeInMs: 40,
            word: 'When',
          },
          {
            timeInMs: 160,
            word: 'the',
          },
          {
            timeInMs: 820,
            word: 'truth',
          },
          {
            timeInMs: 1290,
            word: 'is',
          },
          {
            timeInMs: 1630,
            word: 'found',
          },
          {
            timeInMs: 3090,
            word: 'to',
          },
          {
            timeInMs: 3370,
            word: 'be',
          },
          {
            timeInMs: 5920,
            word: 'lies',
          },
        ],
      },
    ],
    tags: [],
  });
});

test('offset moves every line and word before the durations', () => {
  const lrc = LRC.parse(`\
[offset:500]
[00:01.00]<00:01.00>One <00:01.50>two
[00:03.00]Three\
`);

  const [, first, second] = lrc.lines;
  expect(first.timeInMs).toBe(1500);
  expect(first.duration).toBe(2000);
  expect(first.words.map((word) => word.timeInMs)).toEqual([1500, 2000]);
  expect(second.timeInMs).toBe(3500);
});

test('enhanced lyrics preserve text between timestamps', () => {
  const cases = [
    { input: "<00:10.00> I <00:10.20> don't <00:10.50> know,", text: "I don't know,", words: [
      { timeInMs: 10000, word: 'I' }, { timeInMs: 10200, word: "don't" }, { timeInMs: 10500, word: 'know,' },
    ] },
    { input: '<00:10.00> şarkı <00:10.20> söylüyorum <00:10.50> güzel', text: 'şarkı söylüyorum güzel', words: [
      { timeInMs: 10000, word: 'şarkı' }, { timeInMs: 10200, word: 'söylüyorum' }, { timeInMs: 10500, word: 'güzel' },
    ] },
    { input: '<00:10.00> Привет <00:10.20> мир', text: 'Привет мир', words: [
      { timeInMs: 10000, word: 'Привет' }, { timeInMs: 10200, word: 'мир' },
    ] },
    { input: '<00:10.00>君<00:10.20>の', text: '君の', words: [
      { timeInMs: 10000, word: '君' }, { timeInMs: 10200, word: 'の' },
    ] },
    { input: '<00:10.00>so<00:10.20>me', text: 'some', words: [
      { timeInMs: 10000, word: 'so' }, { timeInMs: 10200, word: 'me' },
    ] },
    { input: 'Before <00:10.00>several words <00:10.20>after', text: 'Before several words after', words: [
      { timeInMs: 10000, word: 'several words' }, { timeInMs: 10200, word: 'after' },
    ] },
    { input: '<00:10.00> know <00:11.00>', text: 'know', words: [
      { timeInMs: 10000, word: 'know' },
    ] },
    { input: '<00:10.00> <00:11.00>', text: '', words: [] },
  ];

  for (const { input, text, words } of cases) {
    const line = LRC.parse(`[00:00.00] ${input}`).lines[0];
    expect(line.words, input).toEqual(words);
    expect(line.text, input).toBe(text);
  }
});

test('ordinary angle brackets and untagged spacing remain unchanged', () => {
  for (const text of ['I <3 you', 'one  < two']) {
    const line = LRC.parse(`[00:00.00] ${text}`).lines[0];
    expect(line.text).toBe(text);
    expect(line.words).toEqual([]);
  }
});

test('offset applies once to shared words on multi-timestamp lines', () => {
  const lrc = LRC.parse('[offset:500]\n[00:01.00][00:03.00]<00:01.00>One <00:01.50>two');
  const [, first, second] = lrc.lines;
  expect(first.timeInMs).toBe(1500);
  expect(second.timeInMs).toBe(3500);
  expect(first.words).toBe(second.words);
  expect(first.words).toEqual([{ timeInMs: 1500, word: 'One' }, { timeInMs: 2000, word: 'two' }]);
});
