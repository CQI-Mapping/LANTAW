import { readFileSync } from 'node:fs'
import { expect, request, test, type APIRequestContext } from '@playwright/test'

// Credentials come from the environment (or a gitignored .env.test). Nothing
// secret is stored in this file. Create .env.test with:
//   E2E_ADMIN_EMAIL=...
//   E2E_ADMIN_PASSWORD=...
//   E2E_MANAGER_EMAIL=...
//   E2E_MANAGER_PASSWORD=...
// Opt in to write probes with E2E_WRITE_PROBES=1 (they attempt no-op updates).
function fromEnvFile(name: string): string | undefined {
  for (const file of ['.env.test', '.env']) {
    try {
      const line = readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .find((l) => l.startsWith(`${name}=`))
      if (line) return line.slice(name.length + 1).trim()
    } catch {
      // file is optional
    }
  }
  return undefined
}

const pick = (name: string) => process.env[name] || fromEnvFile(name) || ''
const supabaseUrl = pick('VITE_SUPABASE_URL')
const anonKey = pick('VITE_SUPABASE_ANON_KEY')

type Session = { token: string; userId: string; role: string }

async function signIn(api: APIRequestContext, email: string, password: string): Promise<Session> {
  const response = await api.post(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    headers: { apikey: anonKey, 'Content-Type': 'application/json' },
    data: { email, password },
  })
  expect(response.ok(), `sign-in for ${email}: ${await response.text()}`).toBeTruthy()
  const body = await response.json()
  return { token: body.access_token, userId: body.user.id, role: body.user.role }
}

function restHeaders(token?: string) {
  return {
    apikey: anonKey,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

async function getRows(api: APIRequestContext, path: string, token?: string) {
  const response = await api.get(`${supabaseUrl}/rest/v1/${path}`, {
    headers: restHeaders(token),
  })
  expect(response.ok(), `GET ${path}: ${await response.text()}`).toBeTruthy()
  return response.json() as Promise<Record<string, unknown>[]>
}

const adminEmail = () => pick('E2E_ADMIN_EMAIL')
const adminPassword = () => pick('E2E_ADMIN_PASSWORD')
const managerEmail = () => pick('E2E_MANAGER_EMAIL')
const managerPassword = () => pick('E2E_MANAGER_PASSWORD')

test.describe('Supabase RLS boundaries (direct API, bypassing the UI)', () => {
  test.skip(!supabaseUrl || !anonKey, 'Supabase URL/anon key not configured')

  test('anonymous callers cannot read the program catalog', async () => {
    const api = await request.newContext()
    const rows = await getRows(api, 'programs?select=id,code')
    expect(rows).toEqual([])
  })

  test('admin can read every program', async () => {
    const api = await request.newContext()
    const admin = await signIn(api, adminEmail(), adminPassword())
    const rows = await getRows(api, 'programs?select=id,code', admin.token)
    expect(rows.length).toBeGreaterThan(0)
  })

  test('manager can read only their own program', async () => {
    const api = await request.newContext()
    const manager = await signIn(api, managerEmail(), managerPassword())
    const profile = await getRows(
      api,
      `profiles?select=program_id&id=eq.${manager.userId}`,
      manager.token,
    )
    const ownProgramId = profile[0]?.program_id
    expect(ownProgramId, 'test manager needs a program_id').toBeTruthy()

    const programs = await getRows(api, 'programs?select=id,code', manager.token)
    const leaked = programs.filter((p) => p.id !== ownProgramId)
    expect(
      leaked,
      `manager sees programs outside their assignment: ${JSON.stringify(leaked)}`,
    ).toEqual([])
  })

  test('manager sees only their program outcomes and shared global ones', async () => {
    const api = await request.newContext()
    const manager = await signIn(api, managerEmail(), managerPassword())
    const profile = await getRows(
      api,
      `profiles?select=program_id&id=eq.${manager.userId}`,
      manager.token,
    )
    const ownProgramId = profile[0]?.program_id
    expect(ownProgramId, 'test manager needs a program_id').toBeTruthy()

    const outcomes = await getRows(
      api,
      'admin_program_outcomes?select=id,program_id',
      manager.token,
    )
    const foreign = outcomes.filter(
      (o) => o.program_id !== null && o.program_id !== ownProgramId,
    )
    expect(foreign, 'manager sees another program\'s outcomes').toEqual([])
  })

  test('manager activity logs exclude admin accounts', async () => {
    const api = await request.newContext()
    const admin = await signIn(api, adminEmail(), adminPassword())
    const manager = await signIn(api, managerEmail(), managerPassword())
    const adminProfiles = await getRows(
      api,
      'profiles?select=email&role=eq.admin',
      admin.token,
    )
    const adminEmails = new Set(adminProfiles.map((p) => p.email))
    const logs = await getRows(
      api,
      'activity_logs?select=id,user_email&limit=300',
      manager.token,
    )
    const leaked = logs.filter((log) => adminEmails.has(log.user_email))
    expect(leaked, 'manager sees admin activity').toEqual([])
  })

  test('manager cannot change a course in another program', async () => {
    test.skip(
      pick('E2E_WRITE_PROBES') !== '1',
      'set E2E_WRITE_PROBES=1 to run the opt-in no-op update probe',
    )
    const api = await request.newContext()
    const admin = await signIn(api, adminEmail(), adminPassword())
    const manager = await signIn(api, managerEmail(), managerPassword())
    const managerProfile = await getRows(
      api,
      `profiles?select=program_id&id=eq.${manager.userId}`,
      manager.token,
    )
    const ownProgramId = managerProfile[0]?.program_id

    const courses = await getRows(
      api,
      `courses?select=id,code,program_id&program_id=not.eq.${ownProgramId}&limit=1`,
      admin.token,
    )
    test.skip(courses.length === 0, 'no course outside the manager program to probe')

    const target = courses[0]
    const response = await api.patch(
      `${supabaseUrl}/rest/v1/courses?id=eq.${target.id}`,
      {
        headers: { ...restHeaders(manager.token), 'Content-Type': 'application/json' },
        data: { code: target.code },
      },
    )
    expect(response.ok()).toBeTruthy()
    // RLS blocks the row entirely: PostgREST returns an empty array, not the row.
    expect(await response.json(), 'manager mutated a course outside their program').toEqual([])
  })
})

test.describe('UI smoke', () => {
  test.skip(!managerEmail() || !managerPassword(), 'manager credentials not configured')

  test('manager can sign in and reach a scoped page', async ({ page }) => {
    await page.goto('/')
    await page.locator('#email').fill(managerEmail())
    await page.locator('#password').fill(managerPassword())
    await page.getByRole('button', { name: /Sign In/ }).click()
    await expect(page.getByText('Program Outcomes', { exact: true }).first()).toBeVisible({
      timeout: 20_000,
    })
  })
})
