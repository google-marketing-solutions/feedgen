/**
 * Copyright 2023 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *       http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { CONFIG, Status } from '../src/config';

interface ValidationRule {
  values: string[];
  showDropdown: boolean;
  allowInvalid: boolean;
}

function a1ToKey(a1: string): string {
  const match = a1.match(/^([A-Z]+)(\d+)$/);
  if (!match) return a1;
  let col = 0;
  for (const ch of match[1]) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  return `${Number(match[2])},${col}`;
}

function setupMockEnv(overrides: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>([
    ['2,2', 'Item ID'],
    ['2,3', 'Title'],
    ['2,4', 'Description'],
    ['2,5', 'Link'],
    ['2,6', 'Image Link'],
    ['2,7', true],
    ['2,8', true],
    ['2,9', false],
    ['5,2', 'my-gcp-project'],
    ['5,3', '♊ Gemini'],
    ['5,4', 'gemini-3.8-flash'],
    ['5,9', 'global'],
    ['8,2', 0.9],
    ['8,3', 65536],
    ['8,4', 32],
    ['8,5', 1],
    ['8,6', 4],
    ['8,8', false],
    ['10,2', 'Description prompt\n'],
    ['14,2', 0.1],
    ['14,3', 65536],
    ['14,4', 1],
    ['14,5', 0.2],
    ['14,6', 0],
    ['14,8', false],
    ['16,2', 'Title prompt\n'],
    ['19,2', true],
    ['20,2', true],
    ['21,2', 'Size, S, M, L, XL'],
  ]);
  for (const [k, v] of Object.entries(overrides)) {
    values.set(a1ToKey(k), v);
  }

  const validations = new Map<string, ValidationRule>();
  const writtenRanges: Array<{ key: string; values: unknown[][] }> = [];
  const generatedWrites: unknown[][][] = [];
  const fetchMock = jest.fn();

  const configSheet = {
    getName: () => CONFIG.sheets.config.name,
    getRange: (
      rowOrA1: number | string,
      col?: number,
      numRows?: number,
      numCols?: number
    ) => {
      const isA1 = typeof rowOrA1 === 'string';
      const key = isA1
        ? a1ToKey(rowOrA1)
        : numRows !== undefined && numCols !== undefined
        ? `${rowOrA1},${col},${numRows},${numCols}`
        : `${rowOrA1},${col}`;
      return {
        getValue: () => values.get(key) ?? '',
        setValue: (val: unknown) => values.set(key, val),
        setValues: (vals: unknown[][]) =>
          writtenRanges.push({ key, values: vals }),
        setDataValidation: (rule: ValidationRule) =>
          validations.set(isA1 ? rowOrA1 : key, rule),
      };
    },
  };

  const generatedSheet = {
    getRange: () => ({
      setValues: (vals: unknown[][]) => generatedWrites.push(vals),
    }),
  };

  const spreadsheet = {
    getSheetByName: (name: string) => {
      if (name === CONFIG.sheets.config.name) return configSheet;
      if (name === CONFIG.sheets.generated.name) return generatedSheet;
      return null;
    },
  };

  Object.assign(globalThis, {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => spreadsheet,
      flush: jest.fn(),
      newDataValidation: () => {
        const rule: ValidationRule = {
          values: [],
          showDropdown: false,
          allowInvalid: true,
        };
        const builder = {
          requireValueInList: (vals: string[], showDropdown: boolean) => {
            rule.values = vals;
            rule.showDropdown = showDropdown;
            return builder;
          },
          setAllowInvalid: (allow: boolean) => {
            rule.allowInvalid = allow;
            return builder;
          },
          build: () => ({ ...rule }),
        };
        return builder;
      },
    },
    UrlFetchApp: { fetch: fetchMock },
    ScriptApp: { getOAuthToken: () => 'test-token' },
    Logger: { log: jest.fn() },
    Utilities: { sleep: jest.fn(), base64Encode: jest.fn() },
  });

  return { values, validations, writtenRanges, generatedWrites, fetchMock };
}

function streamResponse(text: string) {
  return {
    getResponseCode: () => 200,
    getContentText: () =>
      JSON.stringify([
        {
          candidates: [
            { content: { parts: [{ text: 'Thinking...', thought: true }] } },
          ],
        },
        {
          candidates: [
            { content: { parts: [{ text }] }, finishReason: 'STOP' },
          ],
        },
      ]),
  };
}

describe('Gemini 4 model config and validation', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('writes pricing rows and allows unlisted model IDs in D5 without resetting', async () => {
    const env = setupMockEnv({ D5: 'gemini-4-neon', I5: 'invalid-region' });
    const app = await import('../src/app');

    app.init();

    expect(env.writtenRanges).toEqual([
      {
        key: `2,17,${CONFIG.vertexAi.modelPricing.length},7`,
        values: CONFIG.vertexAi.modelPricing,
      },
    ]);
    expect(env.validations.get('D5')).toEqual({
      values: ['gemini-3.8-flash', 'gemini-4-hydrogen'],
      showDropdown: true,
      allowInvalid: true,
    });
    expect(env.validations.get('C5')?.allowInvalid).toBe(false);
    expect(env.validations.get('I5')?.allowInvalid).toBe(false);
    expect(env.values.get(a1ToKey('D5'))).toBe('gemini-4-neon');
    expect(env.values.get(a1ToKey('I5'))).toBe('global');
  });

  it('defaults an empty D5 to the first supported model', async () => {
    const env = setupMockEnv({ D5: '   ' });
    const app = await import('../src/app');

    app.init();

    expect(env.values.get(a1ToKey('D5'))).toBe('gemini-3.8-flash');
  });

  it('parses gemini-4-hydrogen responses and falls back on missing maxOutputTokens', async () => {
    const env = setupMockEnv({
      D5: 'gemini-4-hydrogen',
      C8: '#N/A',
      C14: '',
    });
    env.fetchMock
      .mockReturnValueOnce(
        streamResponse(
          'product attribute keys in original title: Brand | Product Type ' +
            'product category: Activewear ' +
            'product attribute keys: Brand | Product Type | Color ' +
            'product attribute values: ASICS | Running Tight | Black ' +
            'replaced keys: ' +
            'generated title: ASICS Running Tight Black'
        )
      )
      .mockReturnValueOnce(
        streamResponse(
          'description: Soft black ASICS running tight. ' +
            'score: 5 ' +
            'reasoning: Accurate.'
        )
      );
    const app = await import('../src/app');

    app.generateRow(
      ['Item ID', 'Title', 'Description', 'Brand', 'Color'],
      [
        '101',
        'ASICS Running Tight',
        'Soft black running tight.',
        'ASICS',
        '',
        '4',
      ]
    );

    const written = env.generatedWrites[0][0];
    expect(written[CONFIG.sheets.generated.cols.status]).toBe(Status.SUCCESS);
    expect(written[CONFIG.sheets.generated.cols.titleGenerated]).toBe(
      'ASICS Running Tight Black'
    );
    expect(written[CONFIG.sheets.generated.cols.descriptionGenerated]).toBe(
      'Soft black ASICS running tight.'
    );
    for (const [url, options] of env.fetchMock.mock.calls as Array<
      [string, { payload: string }]
    >) {
      expect(url).toContain('/models/gemini-4-hydrogen:streamGenerateContent');
      expect(JSON.parse(options.payload).generationConfig.maxOutputTokens).toBe(
        65536
      );
    }
  });
});
