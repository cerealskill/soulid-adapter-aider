import type { SoulDocument } from '@soulid/core'
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'

export interface AiderAdapterOptions {
  projectPath?: string
  namespace?: string
  overrides?: Partial<SoulDocument>
}

export interface AiderWorkspace {
  /** .aider.conf.yml — main config */
  confYml?: string
  /** .aider.model.settings.yml — per-model settings */
  modelSettingsYml?: string
  /** ~/.aider.conf.yml — global config */
  globalConfYml?: string
  /** .aider.chat.history.md — session history (last N lines) */
  chatHistory?: string
  /** .aider/CONVENTIONS.md or CONVENTIONS.md — project conventions */
  conventionsMd?: string
}

export function readWorkspace(opts: AiderAdapterOptions = {}): AiderWorkspace {
  const cwd  = opts.projectPath ?? process.cwd()
  const home = homedir()
  const r = (p: string) => existsSync(p) ? readFileSync(p, 'utf8') : undefined

  // Chat history: only read last 200 lines to avoid huge context
  let chatHistory: string | undefined
  const histPath = join(cwd, '.aider.chat.history.md')
  if (existsSync(histPath)) {
    const lines = readFileSync(histPath, 'utf8').split('\n')
    chatHistory = lines.slice(-200).join('\n')
  }

  return {
    confYml:          r(join(cwd, '.aider.conf.yml')),
    modelSettingsYml: r(join(cwd, '.aider.model.settings.yml')),
    globalConfYml:    r(join(home, '.aider.conf.yml')),
    chatHistory,
    conventionsMd:    r(join(cwd, 'CONVENTIONS.md')) ??
                      r(join(cwd, '.aider', 'CONVENTIONS.md')),
  }
}

function slugify(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function parseYmlField(yml: string, key: string): string | undefined {
  const m = yml.match(new RegExp(`^${key}:\\s*(.+)`, 'm'))
  return m?.[1]?.trim().replace(/^["']|["']$/g, '')
}

const CAP_KEYWORDS: Record<string, string[]> = {
  code:        ['bash', 'shell', 'auto-commit', 'lint', 'test'],
  github:      ['github', 'git', 'commit', 'push'],
  testing:     ['test', 'pytest', 'jest', 'vitest', 'auto-test'],
  typescript:  ['typescript', '.ts', 'tsconfig'],
  python:      ['python', 'pip', '.py', 'poetry'],
  database:    ['postgres', 'mysql', 'sqlite', 'database'],
  docker:      ['docker', 'dockerfile'],
}

function inferCapabilities(ws: AiderWorkspace): string[] {
  const text = [ws.confYml, ws.globalConfYml, ws.conventionsMd, ws.chatHistory]
    .join('\n').toLowerCase()
  return Object.entries(CAP_KEYWORDS)
    .filter(([, kws]) => kws.some(k => text.includes(k)))
    .map(([cap]) => cap)
}

export function fromWorkspace(opts: AiderAdapterOptions = {}): Partial<SoulDocument> {
  const ns = opts.namespace ?? 'soulid'
  const ws = readWorkspace(opts)

  // Extract model from config
  const conf   = ws.confYml ?? ws.globalConfYml ?? ''
  const model  = parseYmlField(conf, 'model') ?? 'claude-sonnet'
  const editor = parseYmlField(conf, 'editor-model')

  // Name from conventions or project dir
  const convName = ws.conventionsMd?.match(/^#\s+(.+)/m)?.[1]?.trim()
  const projName = (opts.projectPath ?? process.cwd()).split('/').pop() ?? 'aider-agent'
  const name = convName ?? projName

  // Values from conventions
  const valSection = ws.conventionsMd?.match(
    /## (?:Values?|Principles?|Guidelines?|Style)[^\n]*\n([\s\S]*?)(?=\n##|$)/i
  )?.[1] ?? ''
  const values = [...(valSection.matchAll(/^\s*[-*]\s+(.+)/gm))]
    .map(m => slugify(m[1].split('.')[0].split(' ').slice(0, 3).join(' ')))
    .filter(Boolean)

  return {
    soul_id:   `${ns}:${slugify(name)}:v1:001` as any,
    name,
    archetype: 'engineer',
    purpose:   ws.conventionsMd
      ? (ws.conventionsMd.replace(/^#.*$/mg, '').replace(/\n+/g, ' ')
          .match(/[A-Z][^.!?]{10,}[.!?]/)?.[0]?.trim() ?? `${name} — Aider coding agent`)
      : `${name} — Aider coding agent`,
    values: values.length ? values : ['clean-code', 'test-driven', 'minimal-diff'],
    capabilities: inferCapabilities(ws),
    memory: {
      type: 'persistent',
      backend: 'file',
      strategy: 'append-log',
      history_file: '.aider.chat.history.md',
      note: 'Aider persists full chat history in markdown; not pointer-index',
    } as any,
    lineage: {
      origin: `${ns}:${slugify(name)}:v1`,
      created_at: new Date().toISOString().split('T')[0],
      source: opts.projectPath ?? process.cwd(),
    } as any,
    runtime_hints: {
      preferred_runtime: 'aider',
      soul_file: 'CONVENTIONS.md',
      identity_file: '.aider.conf.yml',
      memory_index: '.aider.chat.history.md',
      memory_strategy: 'append-log',
      capabilities_source: '.aider.conf.yml',
      model,
      ...(editor ? { editor_model: editor } : {}),
      config_cascade: ['~/.aider.conf.yml', '<project>/.aider.conf.yml'],
      lifecycle_hooks: {
        on_session_start: 'load .aider.conf.yml, read CONVENTIONS.md if present',
        on_session_end:   'append to .aider.chat.history.md',
        on_migration:     'export soul.json via soulid CLI',
      },
    } as any,
    ...opts.overrides,
  }
}

export function toWorkspace(doc: Partial<SoulDocument>, opts: AiderAdapterOptions = {}): void {
  const base = opts.projectPath ?? process.cwd()
  const path = join(base, 'CONVENTIONS.md')
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const stripped = existing.replace(/<!-- soul:start -->[\s\S]*?<!-- soul:end -->\n*/m, '').trimStart()
  const block = [
    '<!-- soul:start -->',
    `<!-- soul_id: ${doc.soul_id ?? ''} -->`,
    `<!-- adapter: aider | soulid.io -->`,
    '',
    `# ${doc.name ?? 'Agent'} — Conventions`,
    ``,
    `- **Soul ID:** \`${doc.soul_id ?? ''}\``,
    `- **Purpose:** ${doc.purpose ?? ''}`,
    '',
    '<!-- soul:end -->',
    '',
  ].join('\n')
  writeFileSync(path, block + stripped)
}

export { type SoulDocument } from '@soulid/core'
