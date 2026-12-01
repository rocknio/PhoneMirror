import type { UpdateCheckResult } from '../shared/types'

const GITHUB_OWNER = 'rocknio'
const GITHUB_REPO = 'PhoneMirror'
const RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`

/**
 * Compares two semver strings (ignoring leading 'v' and pre-release suffixes).
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (raw: string): [number, number, number] => {
    const clean = raw.trim().replace(/^v/i, '').split('-')[0]
    const parts = clean.split('.').map((p) => Number.parseInt(p, 10))
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0]
  }
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

export async function checkForGitHubUpdate(currentVersion: string): Promise<UpdateCheckResult> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 10000)
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `PhoneMirror/${currentVersion}`
      }
    })
    if (res.status === 404) {
      return {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseUrl: RELEASES_PAGE_URL
      }
    }
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`)
    }
    const data = (await res.json()) as {
      tag_name?: string
      html_url?: string
      body?: string
      published_at?: string
    }
    const latestTag = (data.tag_name || currentVersion).replace(/^v/i, '')
    const hasUpdate = compareSemver(latestTag, currentVersion) > 0
    return {
      currentVersion,
      latestVersion: latestTag,
      hasUpdate,
      releaseUrl: data.html_url || RELEASES_PAGE_URL,
      releaseNotes: data.body ? data.body.slice(0, 1200) : undefined,
      publishedAt: data.published_at
    }
  } finally {
    clearTimeout(timer)
  }
}
