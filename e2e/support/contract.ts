import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export interface ContractFixture {
  http_status: number
  headers: Record<string, string>
  body: unknown
}

/** Load the authoritative shared contract fixture (tests/fixtures/contract). */
export function contract(name: string): ContractFixture {
  const file = resolve(process.cwd(), 'tests/fixtures/contract', `${name}.json`)
  return JSON.parse(readFileSync(file, 'utf8')) as ContractFixture
}
