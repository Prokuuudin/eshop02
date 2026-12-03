// GrinS client export (exporter job "clients") as Hairshop Pro reads it: a run-files pair
//   export-<runId>.xml + export-<runId>.manifest.json
// in its OWN FTPS directory (never the product directory). Pure functions, no I/O.
import { createHash } from 'node:crypto'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import type { FtpsConfig } from '../ftps-client'
import { getFtpsConfigForSource } from '../ftps-client'
import { normalizeRemoteDir, runFilesManifestFailures, type RunFilesSelection } from '../ftps-run-files'

export const CLIENTS_KIND = 'grins-clients'
export const CLIENTS_XML_MAX_BYTES = 10 * 1024 * 1024
export const CLIENTS_MANIFEST_MAX_BYTES = 1024 * 1024
const FIELDS = ['code', 'npp', 'name', 'phone', 'email', 'blocked', 'created', 'modified'] as const
const BLOCKED_VALUES = new Set(['true', 'false', ''])

/** One POTREB row as the exporter publishes it (trimmed strings; '' = empty or NULL). */
export interface GrinsClientRow {
  code: string
  npp: string
  name: string
  phone: string
  email: string
  /** 'true' | 'false' | '' (NULL: treated as blocked) */
  blocked: string
  created: string
  modified: string
}

export interface ClientsManifest {
  runId: string
  xmlFileName: string
  xmlSha256: string
  xmlSizeBytes: number
  clientCount: number
  generatedAt: string
  exporterVersion?: string
}

/** Clients FTPS source: GRINS_FTPS_* credentials, run-files layout, GRINS_CLIENTS_FTPS_REMOTE_DIR. */
export function getClientsFtpsConfig(env: NodeJS.ProcessEnv = process.env): FtpsConfig {
  const raw = env.GRINS_CLIENTS_FTPS_REMOTE_DIR
  if (!raw?.trim()) throw new Error('GRINS_CLIENTS_FTPS_REMOTE_DIR must be set (a directory of its own)')
  const remoteDir = normalizeRemoteDir(raw, 'GRINS_CLIENTS_FTPS_REMOTE_DIR')
  if (!remoteDir || remoteDir === '/') throw new Error('GRINS_CLIENTS_FTPS_REMOTE_DIR must not be the login root')
  const base = getFtpsConfigForSource('primary', env)
  const productDirs = new Set<string>()
  if (base.layout === 'run-files') productDirs.add(base.remoteDir ?? '')
  const productPath = (base.remotePath ?? '').replace(/^\/+/u, '')
  productDirs.add(productPath.includes('/') ? productPath.slice(0, productPath.lastIndexOf('/')) : '')
  const strip = (dir: string) => dir.replace(/^\/+/u, '').replace(/\/+$/u, '')
  if ([...productDirs].some(dir => strip(dir) === strip(remoteDir))) {
    throw new Error('GRINS_CLIENTS_FTPS_REMOTE_DIR must differ from the product export directory')
  }
  return { ...base, layout: 'run-files', remoteDir }
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Contract checks of the manifest against the selected pair and the downloaded XML. */
export function validateClientsManifest(manifestText: string, selection: RunFilesSelection, xml: string):
  { manifest?: ClientsManifest; failures: string[] } {
  const failures = runFilesManifestFailures(manifestText, selection)
  if (failures.length) return { failures }
  const m = JSON.parse(manifestText) as Record<string, unknown>
  if (m.kind !== CLIENTS_KIND) failures.push(`manifest kind ${String(m.kind)} != ${CLIENTS_KIND}`)
  if (m.schemaVersion !== 1) failures.push(`manifest schemaVersion ${String(m.schemaVersion)} unsupported`)
  const sha = sha256Hex(xml)
  if (m.xmlSha256 !== sha) failures.push('XML SHA-256 does not match the manifest')
  const size = Buffer.byteLength(xml, 'utf8')
  if (m.xmlSizeBytes !== size) failures.push(`XML size ${size} != manifest ${String(m.xmlSizeBytes)}`)
  if (!Number.isInteger(m.clientCount) || (m.clientCount as number) < 0) failures.push('manifest clientCount missing')
  const generated = typeof m.generatedAt === 'string' ? Date.parse(m.generatedAt) : Number.NaN
  if (Number.isNaN(generated)) failures.push('manifest generatedAt missing or invalid')
  if (failures.length) return { failures }
  return {
    failures,
    manifest: {
      runId: selection.runId, xmlFileName: selection.xmlName, xmlSha256: sha, xmlSizeBytes: size,
      clientCount: m.clientCount as number, generatedAt: new Date(generated).toISOString(),
      ...(typeof m.exporterVersion === 'string' && { exporterVersion: m.exporterVersion }),
    },
  }
}

const parser = new XMLParser({
  ignoreAttributes: true,
  isArray: (name) => name === 'client',
  // Every value stays an opaque string (card codes keep leading zeros).
  parseTagValue: false,
  trimValues: true,
  // Only the five predefined XML entities; DOCTYPE is refused before parsing.
  processEntities: true,
  htmlEntities: false,
})

/** Parses the clients XML; throws on anything outside the contract (fail closed). */
export function parseClientsXml(xml: string): GrinsClientRow[] {
  const head = xml.slice(0, 4096).toLowerCase()
  if (head.includes('<!doctype') || xml.toLowerCase().includes('<!entity')) throw new Error('clients XML contains a DTD; refused')
  const valid = XMLValidator.validate(xml)
  if (valid !== true) throw new Error(`clients XML is not well-formed: ${valid.err.msg} (line ${valid.err.line})`)
  const root = parser.parse(xml) as { clients?: { client?: Array<Record<string, unknown>> } | '' }
  if (root.clients === undefined) throw new Error('clients XML has no <clients> root')
  const items = (root.clients === '' ? [] : root.clients.client) ?? []
  return items.map((item, i) => {
    const row = {} as GrinsClientRow
    for (const field of FIELDS) {
      const value = item[field]
      if (value === undefined) throw new Error(`client #${i + 1}: <${field}> missing`)
      if (typeof value !== 'string') throw new Error(`client #${i + 1}: <${field}> is not text`)
      row[field] = value
    }
    if (!BLOCKED_VALUES.has(row.blocked)) throw new Error(`client #${i + 1}: <blocked> must be true, false or empty`)
    return row
  })
}
