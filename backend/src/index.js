// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { app } from './app.js'
import { logger } from './logger.js'

const port = app.get('port')
const host = app.get('host')

process.on('unhandledRejection', (reason, p) => logger.error('Unhandled Rejection at: Promise ', p, reason))

app.listen(port).then((server) => {
  if (server) {
    // Allow large CAD uploads over slower connections without Node cutting off after 5 min
    server.requestTimeout = 30 * 60 * 1000
    server.headersTimeout = 60 * 1000
    server.keepAliveTimeout = 65 * 1000
  }
  logger.info(`Feathers app listening on http://${host}:${port}`)
})
