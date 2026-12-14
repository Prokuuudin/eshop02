/* eslint-disable @typescript-eslint/no-require-imports -- Passenger loads the startup file as CommonJS. */
// Install as server.js in the fixed Passenger application root.
const path = require('node:path')
const { layout, activeRelease } = require('./release-layout.cjs')

const { dir, sha, id } = activeRelease(layout(__dirname))
process.chdir(dir)
process.env.HAIRSHOP_RELEASE_SHA = sha
process.env.HAIRSHOP_RELEASE_ID = id
process.env.NEXT_DEPLOYMENT_ID = id
require(path.join(dir, 'server.js'))
