import { execFile } from 'node:child_process'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const tempDirs = []
const scriptPath = path.resolve('scripts/check-release-notes.mjs')
const bunCandidates = [
  process.versions.bun ? process.execPath : undefined,
  process.env.npm_execpath?.includes('bun') ? process.env.npm_execpath : undefined,
  path.join(os.homedir(), '.bun/bin/bun'),
  'bun',
].filter(Boolean)
const bunExecutable =
  bunCandidates.find((candidate) => path.isAbsolute(candidate) && fsSync.existsSync(candidate)) ??
  'bun'

async function run(command, args, options) {
  try {
    const result = await execFileAsync(command, args, options)

    return {
      exitCode: 0,
      stdout: result.stdout,
      stderr: result.stderr,
    }
  } catch (error) {
    error.exitCode = error.code
    throw error
  }
}

async function runCheck(repo, args = [], env = {}) {
  return run(bunExecutable, [scriptPath, '--base', 'HEAD', ...args], {
    cwd: repo,
    env: { ...process.env, ...env },
  })
}

async function makeRepo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'release-notes-check-'))
  tempDirs.push(dir)

  await run('git', ['init'], { cwd: dir })
  await run('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  await run('git', ['config', 'user.name', 'Test User'], { cwd: dir })
  await fs.mkdir(path.join(dir, 'src'), { recursive: true })
  await fs.writeFile(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ version: '0.1.10' }, null, 2)}\n`,
  )
  await fs.writeFile(
    path.join(dir, 'src', 'release-notes.ts'),
    "export const RELEASE_NOTES = [{ version: '0.1.10' }]\n",
  )
  await run('git', ['add', '.'], { cwd: dir })
  await run('git', ['commit', '-m', 'initial'], { cwd: dir })

  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('check-release-notes', () => {
  const botPullRequest = { GITHUB_ACTOR: 'dependabot[bot]', GITHUB_EVENT_NAME: 'pull_request' }

  async function dependencyRepo(change) {
    const repo = await makeRepo()
    const initial = {
      version: '0.1.10',
      scripts: { build: 'vite build' },
      dependencies: { react: '^19.0.0' },
      devDependencies: { vite: '^8.2.0', vitest: '^5.0.2' },
    }
    await fs.writeFile(path.join(repo, 'package.json'), JSON.stringify(initial))
    await run('git', ['add', '.'], { cwd: repo })
    await run('git', ['commit', '-m', 'dependency baseline'], { cwd: repo })
    await fs.writeFile(path.join(repo, 'package.json'), JSON.stringify(change(structuredClone(initial))))
    await fs.writeFile(path.join(repo, 'bun.lock'), 'test lockfile\n')
    return repo
  }

  it('allows only existing development dependency version updates in Dependabot PRs', async () => {
    const repo = await dependencyRepo((pkg) => {
      pkg.devDependencies.vite = '^8.3.8'
      return pkg
    })
    expect((await runCheck(repo, [], botPullRequest)).exitCode).toBe(0)
    for (const env of [
      { ...botPullRequest, GITHUB_ACTOR: 'octocat' },
      { ...botPullRequest, GITHUB_EVENT_NAME: 'push' },
      { ...botPullRequest, GITHUB_EVENT_NAME: '' },
    ]) {
      await expect(runCheck(repo, [], env)).rejects.toMatchObject({ exitCode: 1 })
    }
  })

  it.each([
    ['runtime dependency', (pkg) => { pkg.dependencies.react = '^19.1.0' }],
    ['script', (pkg) => { pkg.scripts.build = 'other-build' }],
    ['version', (pkg) => { pkg.version = '0.2.0' }],
    ['override', (pkg) => { pkg.overrides = { react: '19.1.0' } }],
    ['new dependency', (pkg) => { pkg.devDependencies.newTool = '1.0.0' }],
    ['removed dependency', (pkg) => { delete pkg.devDependencies.vitest }],
    ['URL dependency', (pkg) => { pkg.devDependencies.vite = 'https://example.test/tool.tgz' }],
    ['invalid dependency', (pkg) => { pkg.devDependencies.vite = null }],
  ])('requires notes for a Dependabot %s change', async (_name, mutate) => {
    const repo = await dependencyRepo((pkg) => {
      pkg.devDependencies.vitest = '^5.1.0'
      mutate(pkg)
      return pkg
    })
    await expect(runCheck(repo, [], botPullRequest)).rejects.toMatchObject({ exitCode: 1 })
  })

  it('does not exempt development updates with source changes', async () => {
    const repo = await dependencyRepo((pkg) => {
      pkg.devDependencies.vitest = '^5.1.0'
      return pkg
    })
    await fs.writeFile(path.join(repo, 'src', 'App.tsx'), 'export const changed = true\n')
    await expect(runCheck(repo, [], botPullRequest)).rejects.toMatchObject({ exitCode: 1 })
  })

  it('compares committed dependency changes against the actual merge base', async () => {
    const repo = await dependencyRepo((pkg) => {
      pkg.devDependencies.vite = '^8.3.8'
      return pkg
    })
    await run('git', ['branch', 'base'], { cwd: repo })
    await run('git', ['add', '.'], { cwd: repo })
    await run('git', ['commit', '-m', 'development update'], { cwd: repo })
    const result = await run(bunExecutable, [scriptPath, '--base', 'base'], {
      cwd: repo, env: { ...process.env, ...botPullRequest },
    })
    expect(result.exitCode).toBe(0)
  })

  it('fails for runtime changes without release notes', async () => {
    const repo = await makeRepo()
    await fs.writeFile(path.join(repo, 'src', 'App.tsx'), 'export function App() { return null }\n')

    await expect(runCheck(repo)).rejects.toMatchObject({
      exitCode: 1,
    })
  })

  it('passes for runtime changes with release notes', async () => {
    const repo = await makeRepo()
    await fs.writeFile(path.join(repo, 'src', 'App.tsx'), 'export function App() { return null }\n')
    await fs.writeFile(
      path.join(repo, 'src', 'release-notes.ts'),
      "export const RELEASE_NOTES = [{ version: '0.1.10' }, { version: '0.1.11' }]\n",
    )

    const result = await runCheck(repo)

    expect(result.exitCode).toBe(0)
  })

  it('passes for test-only changes', async () => {
    const repo = await makeRepo()
    await fs.mkdir(path.join(repo, 'src', 'test'), { recursive: true })
    await fs.writeFile(path.join(repo, 'src', 'test', 'sample.test.ts'), 'import { it } from "vitest"\n')

    const result = await runCheck(repo)

    expect(result.exitCode).toBe(0)
  })

  it('passes with the skip marker', async () => {
    const repo = await makeRepo()
    await fs.writeFile(path.join(repo, 'src', 'App.tsx'), 'export function App() { return null }\n')

    const result = await runCheck(repo, ['--message', '[skip release-notes]'])

    expect(result.exitCode).toBe(0)
  })

  it('reads the skip marker from the pull-request head commit', async () => {
    const repo = await makeRepo()
    await fs.writeFile(path.join(repo, 'src', 'App.tsx'), 'export function App() { return null }\n')
    await run('git', ['add', '.'], { cwd: repo })
    await run('git', ['commit', '-m', 'maintenance [skip release-notes]'], { cwd: repo })
    await run('git', [
      'update-ref',
      'refs/remotes/origin/dependabot/test-update',
      'HEAD',
    ], { cwd: repo })
    await run('git', ['reset', '--hard', 'HEAD~1'], { cwd: repo })
    await fs.writeFile(path.join(repo, 'src', 'App.tsx'), 'export function App() { return null }\n')

    const result = await runCheck(repo, [], {
      GITHUB_HEAD_REF: 'dependabot/test-update',
    })

    expect(result.exitCode).toBe(0)
  })

  it('passes for Dependabot-only GitHub Actions updates', async () => {
    const repo = await makeRepo()
    const workflowDir = path.join(repo, '.github', 'workflows')
    await fs.mkdir(workflowDir, { recursive: true })
    await fs.writeFile(
      path.join(workflowDir, 'publish.yml'),
      'steps:\n  - uses: docker/build-push-action@v7\n',
    )

    const result = await runCheck(repo, [], { GITHUB_ACTOR: 'dependabot[bot]' })

    expect(result.exitCode).toBe(0)
  })

  it('fails for non-Dependabot GitHub Actions updates without release notes', async () => {
    const repo = await makeRepo()
    const workflowDir = path.join(repo, '.github', 'workflows')
    await fs.mkdir(workflowDir, { recursive: true })
    await fs.writeFile(
      path.join(workflowDir, 'publish.yml'),
      'steps:\n  - uses: docker/build-push-action@v7\n',
    )

    await expect(runCheck(repo, [], { GITHUB_ACTOR: 'octocat' })).rejects.toMatchObject({
      exitCode: 1,
    })
  })

  it('fails for Dependabot runtime source updates without release notes', async () => {
    const repo = await makeRepo()
    await fs.writeFile(path.join(repo, 'src', 'App.tsx'), 'export function App() { return null }\n')

    await expect(
      runCheck(repo, [], { GITHUB_ACTOR: 'dependabot[bot]' }),
    ).rejects.toMatchObject({
      exitCode: 1,
    })
  })

  it('fails when the current package version has no release note', async () => {
    const repo = await makeRepo()
    await fs.writeFile(
      path.join(repo, 'package.json'),
      `${JSON.stringify({ version: '0.1.11' }, null, 2)}\n`,
    )

    await expect(runCheck(repo, ['--require-current-version'])).rejects.toMatchObject({
      exitCode: 1,
    })
  })

  it('does not skip the current-version check with the skip marker', async () => {
    const repo = await makeRepo()
    await fs.writeFile(
      path.join(repo, 'package.json'),
      `${JSON.stringify({ version: '0.1.11' }, null, 2)}\n`,
    )

    await expect(
      runCheck(repo, ['--require-current-version', '--message', '[skip release-notes]']),
    ).rejects.toMatchObject({
      exitCode: 1,
    })
  })
})
