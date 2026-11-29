#!/usr/bin/env node

const baseUrl = (process.argv[2] || 'http://localhost:4000').replace(/\/$/, '')
const adminUsername = process.argv[3]
const adminPassword = process.argv[4]

let passed = 0
let failed = 0

function pass(name, detail = '') {
  passed++
  console.log(`[PASS] ${name}${detail ? ` - ${detail}` : ''}`)
}

function fail(name, reason) {
  failed++
  console.error(`[FAIL] ${name} - ${reason}`)
}

async function run() {
  console.log(`Running ParkPro smoke test against: ${baseUrl}\n`)

  // Check 1: GET /api/health returns ok:true and demoLogin:false
  try {
    const res = await fetch(`${baseUrl}/api/health`)
    const data = await res.json()
    if (res.status === 200 && data.ok === true && data.demoLogin === false) {
      pass('GET /api/health returns ok:true and demoLogin:false')
    } else {
      fail('GET /api/health returns ok:true and demoLogin:false', `status=${res.status}, body=${JSON.stringify(data)}`)
    }
  } catch (err) {
    fail('GET /api/health returns ok:true and demoLogin:false', err.message)
  }

  // Check 2: POST /api/auth/demo returns 404
  try {
    const res = await fetch(`${baseUrl}/api/auth/demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'owner' }),
    })
    if (res.status === 404) {
      pass('POST /api/auth/demo returns 404')
    } else {
      fail('POST /api/auth/demo returns 404', `expected 404, got status=${res.status}`)
    }
  } catch (err) {
    fail('POST /api/auth/demo returns 404', err.message)
  }

  // Check 3: POST /api/demo/reset WITHOUT token returns 404 or 401, never 200
  try {
    const res = await fetch(`${baseUrl}/api/demo/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    if (res.status === 404 || res.status === 401) {
      pass('POST /api/demo/reset without token returns 404 or 401 (never 200)', `status ${res.status}`)
    } else {
      fail('POST /api/demo/reset without token returns 404 or 401 (never 200)', `expected 404 or 401, got status=${res.status}`)
    }
  } catch (err) {
    fail('POST /api/demo/reset without token returns 404 or 401 (never 200)', err.message)
  }

  // Check 4: POST /api/auth/login with wrong password returns 401
  try {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'nonexistent-user-xyz', password: 'wrong-password-123' }),
    })
    if (res.status === 401) {
      pass('POST /api/auth/login with wrong password returns 401')
    } else {
      fail('POST /api/auth/login with wrong password returns 401', `expected 401, got status=${res.status}`)
    }
  } catch (err) {
    fail('POST /api/auth/login with wrong password returns 401', err.message)
  }

  // Check 5: If admin credentials were given: log in, check GET /api/auth/me works, then log out
  if (adminUsername && adminPassword) {
    try {
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: adminUsername, password: adminPassword }),
      })
      const loginData = await loginRes.json()
      if (loginRes.status === 200 && loginData.token) {
        pass('POST /api/auth/login with admin credentials succeeds')
        const token = loginData.token

        // Verify GET /api/auth/me works
        const meRes = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        const meData = await meRes.json()
        if (meRes.status === 200 && meData.user) {
          pass('GET /api/auth/me returns authenticated user')
        } else {
          fail('GET /api/auth/me returns authenticated user', `status=${meRes.status}, body=${JSON.stringify(meData)}`)
        }

        // Verify POST /api/auth/logout works
        const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        })
        if (logoutRes.status === 200) {
          pass('POST /api/auth/logout ends session')
        } else {
          fail('POST /api/auth/logout ends session', `expected 200, got status=${logoutRes.status}`)
        }
      } else {
        fail('POST /api/auth/login with admin credentials succeeds', `expected 200, got status=${loginRes.status}: ${JSON.stringify(loginData)}`)
      }
    } catch (err) {
      fail('Admin authentication check', err.message)
    }
  }

  // Check 6: GET / returns HTML (the app is served)
  try {
    const res = await fetch(`${baseUrl}/`)
    const contentType = res.headers.get('content-type') || ''
    const text = await res.text()
    if (res.status === 200 && (contentType.includes('text/html') || text.includes('<!doctype html>') || text.includes('<html'))) {
      pass('GET / returns HTML (app is served)')
    } else {
      fail('GET / returns HTML (app is served)', `status=${res.status}, content-type=${contentType}`)
    }
  } catch (err) {
    fail('GET / returns HTML (app is served)', err.message)
  }

  // Check 7: GET /manifest.webmanifest returns JSON
  try {
    const res = await fetch(`${baseUrl}/manifest.webmanifest`)
    const data = await res.json()
    if (res.status === 200 && typeof data === 'object' && data !== null && data.name) {
      pass('GET /manifest.webmanifest returns valid JSON manifest')
    } else {
      fail('GET /manifest.webmanifest returns valid JSON manifest', `status=${res.status}`)
    }
  } catch (err) {
    fail('GET /manifest.webmanifest returns valid JSON manifest', err.message)
  }

  console.log(`\nSmoke test finished: ${passed} passed, ${failed} failed.`)
  if (failed > 0) {
    process.exit(1)
  }
}

run().catch((err) => {
  console.error('Unexpected smoke test failure:', err)
  process.exit(1)
})
