import { base } from '@deltaguard/eslint-config/base';
import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  ...base,
  {
    rules: {
      // Security (XSS): nothing is ever rendered as raw HTML.
      'react/no-danger': 'error',
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: 'Never write HTML strings into the DOM.' },
        { property: 'outerHTML', message: 'Never write HTML strings into the DOM.' },
        { property: 'insertAdjacentHTML', message: 'Never write HTML strings into the DOM.' },
      ],
      // The portal holds no secrets at all: no service role key, no tokens.
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/SERVICE_ROLE|SECRET|TOKEN|PRIVATE|PASSWORD/]",
          message: 'The client portal never reads secrets.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/admin/**', '@deltaguard/admin', '@deltaguard/admin/**'],
              message: 'The portal never imports admin console code.',
            },
          ],
        },
      ],
    },
  },
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts']),
]);
