import { createRequire } from 'node:module'
import * as parser from '@typescript-eslint/parser'
import { ESLintUtils, type TSESLint } from '@typescript-eslint/utils'
import type { ESLint, Linter } from 'eslint'
import { analyzeFile, type AnalysisOptions } from 'hunt-any'

const { name, version } = createRequire(import.meta.url)('../package.json') as {
  name: string
  version: string
}

const noUnsafeReference: TSESLint.RuleModule<'unsafeReference' | 'incomplete', [AnalysisOptions]> = {
  meta: {
    type: 'problem',
    docs: { description: 'Find references whose resolved type contains `any`.' },
    schema: [
      {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['focused', 'exhaustive'] },
          includeTests: { type: 'boolean' },
          ignoreOrigins: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['package', 'member', 'reason'],
              properties: {
                package: { type: 'string' },
                member: { type: 'string' },
                reason: { type: 'string' },
              },
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      unsafeReference: 'Type contains `any` via {{paths}}.',
      incomplete: 'Type analysis is incomplete. {{reason}}',
    },
  },
  defaultOptions: [{}],
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const { sourceCode } = context

    return {
      Program(node) {
        const file = services.esTreeNodeToTSNodeMap.get(node)
        const report = analyzeFile(services.program, file, context.options[0])
        const origins = new Map(report.origins.map(origin => [origin.id, origin]))

        for (const finding of report.findings) {
          // Keep editor diagnostics readable even when an SDK exposes hundreds of fields.
          const paths = finding.paths.slice(0, 3).map(({ originId, segments, classification }) => {
            const path = segments.join(' → ')
            const origin = origins.get(originId)
            if (!origin) return `${path} (unknown source)`
            const source = origin.packageName ?? `${origin.file}:${origin.line}:${origin.column}`
            return `${path} (${classification}, ${origin.exact ? '' : 'near '}${origin.label} in ${source})`
          })
          const remaining = finding.paths.length - paths.length
          if (remaining > 0) paths.push(`+${remaining} more origin${remaining === 1 ? '' : 's'}`)
          context.report({
            loc: {
              start: sourceCode.getLocFromIndex(finding.start),
              end: sourceCode.getLocFromIndex(finding.end),
            },
            messageId: 'unsafeReference',
            data: { paths: paths.join(', ') },
          })
        }

        if (!report.complete) {
          const issue = report.issues[0]
          context.report({
            loc: { line: issue?.line ?? 1, column: (issue?.column ?? 1) - 1 },
            messageId: 'incomplete',
            data: { reason: issue?.message ?? 'Run a project scan for details.' },
          })
        }
      },
    }
  },
}

const plugin: ESLint.Plugin = {
  meta: { name, version, namespace: 'hunt-any' },
  // ESLint's public rule context is language-agnostic. This rule requires
  // TypeScript's narrower context, checked at runtime by getParserServices.
  rules: { 'no-unsafe-reference': noUnsafeReference } as unknown as ESLint.Plugin['rules'],
}

const recommended: Linter.Config = {
  name: 'hunt-any/recommended',
  files: ['**/*.{ts,tsx,mts,cts}'],
  languageOptions: { parser, parserOptions: { projectService: true } },
  plugins: { 'hunt-any': plugin },
  rules: { 'hunt-any/no-unsafe-reference': 'warn' },
}

const huntAny: ESLint.Plugin & { configs: { recommended: Linter.Config } } = Object.assign(plugin, {
  configs: { recommended },
})

export default huntAny
