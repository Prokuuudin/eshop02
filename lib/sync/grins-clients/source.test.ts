import { describe, expect, it } from 'vitest'
import { getClientsFtpsConfig, parseClientsXml, validateClientsManifest } from './source'
import { clientsXml, row, snapshot } from './test-fixtures'

const at = new Date('2026-12-04T17:30:00.123Z')

describe('parseClientsXml', () => {
  it('round-trips every field as an opaque string, entities decoded', () => {
    const rows = [row('0042', { name: 'A & B <C>', phone: '' }), row('7', { blocked: '' })]
    expect(parseClientsXml(clientsXml(rows))).toEqual(rows)
    expect(parseClientsXml(clientsXml([]))).toEqual([])
  })

  it('refuses DTDs, missing fields and unknown blocked values', () => {
    expect(() => parseClientsXml('<!DOCTYPE x [<!ENTITY a "b">]><clients></clients>')).toThrow(/DTD/u)
    expect(() => parseClientsXml('<clients><client><code>1</code></client></clients>')).toThrow(/missing/u)
    expect(() => parseClientsXml(clientsXml([row('1', { blocked: 'yes' })]))).toThrow(/blocked/u)
    expect(() => parseClientsXml('<root><item/></root>')).toThrow(/no <clients>/u)
    expect(() => parseClientsXml('<clients><client>')).toThrow(/well-formed/u)
  })
})

describe('validateClientsManifest', () => {
  it('accepts the exporter contract', () => {
    const s = snapshot([row('1')], at)
    const { manifest, failures } = validateClientsManifest(s.manifest.content, s.selection, s.xml.content)
    expect(failures).toEqual([])
    expect(manifest).toMatchObject({ runId: s.selection.runId, clientCount: 1, generatedAt: at.toISOString() })
  })

  it.each([
    [{ kind: 'products' }, /kind/u],
    [{ xmlSha256: '0'.repeat(64) }, /SHA-256/u],
    [{ xmlSizeBytes: 1 }, /size/u],
    [{ runId: '20260101T000000000000Z-1' }, /runId/u],
    [{ generatedAt: 'yesterday' }, /generatedAt/u],
    [{ schemaVersion: 2 }, /schemaVersion/u],
  ])('rejects %o', (over, pattern) => {
    const s = snapshot([row('1')], at, over)
    const { manifest, failures } = validateClientsManifest(s.manifest.content, s.selection, s.xml.content)
    expect(manifest).toBeUndefined()
    expect(failures.join('; ')).toMatch(pattern)
  })
})

describe('getClientsFtpsConfig', () => {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', GRINS_FTPS_HOST: 'ftps.example.invalid', GRINS_FTPS_USER: 'u', GRINS_FTPS_PASSWORD: 'p', GRINS_FTPS_SOURCE_LAYOUT: 'run-files', GRINS_FTPS_REMOTE_DIR: '/grins-feed' }

  it('reuses the GrinS FTPS credentials with its own run-files directory', () => {
    expect(getClientsFtpsConfig({ ...env, GRINS_CLIENTS_FTPS_REMOTE_DIR: '/grins-clients/' })).toMatchObject({
      host: 'ftps.example.invalid', layout: 'run-files', remoteDir: '/grins-clients',
    })
  })

  it('refuses a missing directory, the login root or the product directory', () => {
    expect(() => getClientsFtpsConfig(env)).toThrow(/must be set/u)
    expect(() => getClientsFtpsConfig({ ...env, GRINS_CLIENTS_FTPS_REMOTE_DIR: '/' })).toThrow(/login root/u)
    expect(() => getClientsFtpsConfig({ ...env, GRINS_CLIENTS_FTPS_REMOTE_DIR: 'grins-feed' })).toThrow(/differ/u)
    const fixed = { ...env, GRINS_FTPS_SOURCE_LAYOUT: 'fixed', GRINS_FTPS_REMOTE_PATH: '/feed/export.xml' }
    expect(() => getClientsFtpsConfig({ ...fixed, GRINS_CLIENTS_FTPS_REMOTE_DIR: '/feed' })).toThrow(/differ/u)
  })
})
