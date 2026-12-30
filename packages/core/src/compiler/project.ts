import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import ts from 'typescript'

function portablePath(root: string, file: string) {
  return (relative(root, file) || '.').replaceAll('\\', '/')
}

// A named package survives a checkout move. Keep the config path too, since a
// workspace can contain multiple projects using the same package manifest.
function inferredId(config: string, display: string): string {
  for (let dir = dirname(config); ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      const pkg: unknown = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''))
      if (
        pkg &&
        typeof pkg === 'object' &&
        'name' in pkg &&
        typeof pkg.name === 'string' &&
        pkg.name.trim()
      ) {
        return `package:${pkg.name}:${portablePath(dir, config)}`
      }
    }
    if (dir === dirname(dir) || existsSync(join(dir, '.git'))) break
  }
  return `path:${display}`
}

// Use the compiler's parsed options, including inherited choices. Formatting,
// diagnostic presentation and output-only options do not affect type coverage.
const semanticOptions = [
  'target',
  'lib',
  'libReplacement',
  'noLib',
  'types',
  'module',
  'moduleResolution',
  'moduleDetection',
  'moduleSuffixes',
  'customConditions',
  'resolvePackageJsonImports',
  'resolvePackageJsonExports',
  'allowImportingTsExtensions',
  'allowArbitraryExtensions',
  'allowSyntheticDefaultImports',
  'allowUmdGlobalAccess',
  'esModuleInterop',
  'resolveJsonModule',
  'noResolve',
  'preserveSymlinks',
  'forceConsistentCasingInFileNames',
  'verbatimModuleSyntax',
  'composite',
  'disableSourceOfProjectReferenceRedirect',
  'isolatedModules',
  'allowJs',
  'checkJs',
  'maxNodeModuleJsDepth',
  'noCheck',
  'skipLibCheck',
  'skipDefaultLibCheck',
  'strict',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictNullChecks',
  'strictPropertyInitialization',
  'strictBuiltinIteratorReturn',
  'alwaysStrict',
  'noImplicitAny',
  'noImplicitThis',
  'noImplicitOverride',
  'noUncheckedIndexedAccess',
  'noUncheckedSideEffectImports',
  'noPropertyAccessFromIndexSignature',
  'useUnknownInCatchVariables',
  'exactOptionalPropertyTypes',
  'useDefineForClassFields',
  'experimentalDecorators',
  'jsx',
  'jsxFactory',
  'jsxFragmentFactory',
  'jsxImportSource',
  'reactNamespace',
]

// TypeScript rebases inherited file selectors onto the leaf config in raw.
// Hash the selectors, not fileNames, so adding a matching file is a normal diff.
function selection(parsed: ts.ParsedCommandLine, normalize: (path: string) => string) {
  const { files, include, exclude }: { files?: string[]; include?: string[]; exclude?: string[] } =
    parsed.raw ?? {}
  const normalized = (specs: string[]) =>
    [
      ...new Set(specs.map(spec => normalize(spec.replaceAll('\\', '/').replace(/^\$\{configDir\}/, './')))),
    ].sort()
  const defaultExcludes = [parsed.options.outDir, parsed.options.declarationDir].filter(
    dir => dir !== undefined,
  )
  return {
    files: normalized(files ?? []),
    include: normalized(include ?? (files === undefined ? ['**/*'] : [])),
    exclude: normalized(exclude ?? defaultExcludes),
    references: normalized(parsed.projectReferences?.map(ts.resolveProjectReferencePath) ?? []),
  }
}

function compilerFingerprint(dir: string, options: ts.CompilerOptions, parsed?: ts.ParsedCommandLine) {
  const semantics = Object.fromEntries(semanticOptions.map(key => [key, options[key]]))
  const normalize = (path: string) => portablePath(dir, resolve(dir, path))
  // Inherited "paths" resolve from the config declaring them unless baseUrl
  // overrides it. Alias keys are unordered, but fallback target order matters.
  const base = options.baseUrl ?? (typeof options.pathsBasePath === 'string' ? options.pathsBasePath : dir)
  const aliases = options.paths
  const paths =
    aliases &&
    Object.keys(aliases)
      .sort()
      .map(key => [key, aliases[key].map(path => portablePath(dir, resolve(dir, base, path)))])
  const settings = {
    ...semantics,
    paths,
    selection: parsed && selection(parsed, normalize),
    baseUrl: options.baseUrl === undefined ? undefined : normalize(options.baseUrl),
    rootDir: options.rootDir === undefined ? undefined : normalize(options.rootDir),
    rootDirs: options.rootDirs?.map(normalize),
    typeRoots: options.typeRoots?.map(normalize),
  }
  return createHash('sha256').update(JSON.stringify(settings)).digest('hex')
}

export function projectIdentity(
  config: string,
  options: ts.CompilerOptions,
  projectId?: string,
  parsed?: ts.ParsedCommandLine,
) {
  if (projectId !== undefined && (typeof projectId !== 'string' || !projectId.trim())) {
    throw new Error('projectId must be a non-empty string.')
  }
  const path = portablePath(process.cwd(), config)
  // On Windows relative() returns an absolute path between volumes.
  const project = isAbsolute(path) ? `${basename(dirname(config))}/${basename(config)}` : path
  return {
    project,
    projectId: projectId?.trim() ?? inferredId(config, project),
    compilerHash: compilerFingerprint(dirname(config), options, parsed),
  }
}
