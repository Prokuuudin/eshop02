/**
 * Writes synthetic sample mailings (HTML, plain text, .eml) to a folder for viewing in a browser
 * or a mail program. Sends nothing and connects to nothing: see lib/mailings/mail-samples.ts.
 *
 *   npm run mailings:samples -- [output-folder]   (default: <system temp>/hairshop-mailing-samples)
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildMailingSamples } from '../lib/mailings/mail-samples'

async function main(): Promise<void> {
  const folder = path.resolve(process.argv[2] ?? path.join(tmpdir(), 'hairshop-mailing-samples'))
  await mkdir(folder, { recursive: true })
  for (const sample of await buildMailingSamples()) {
    await writeFile(path.join(folder, `${sample.name}.html`), sample.html, 'utf8')
    await writeFile(path.join(folder, `${sample.name}.txt`), sample.text, 'utf8')
    await writeFile(path.join(folder, `${sample.name}.eml`), sample.eml)
    console.log(`${sample.name}: ${Buffer.byteLength(sample.html)} bytes HTML`)
  }
  console.log(`Written to ${folder}`)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
