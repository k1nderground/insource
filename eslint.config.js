import { readdirSync } from 'node:fs';
import js from '@eslint/js';
import ts from 'typescript-eslint';
import globals from 'globals';
import hooks from 'eslint-plugin-react-hooks';
const moduleNames = readdirSync(new URL('./backend/src/modules', import.meta.url), {
  withFileTypes: true,
})
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
export default ts.config(
  { ignores: ['**/dist/**', 'node_modules/**', 'coverage/**', '.test-runtime/**'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    files: ['frontend/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': hooks },
    rules: hooks.configs.recommended.rules,
  },
  ...moduleNames.map((name) => ({
    files: [`backend/src/modules/${name}/**/*.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: `(?:^|/)(?:${moduleNames.filter((other) => other !== name).join('|')})(?:$|/(?!index\\.js$))`,
              message: 'Import another module through its public index.js only.',
            },
          ],
        },
      ],
    },
  })),
);
