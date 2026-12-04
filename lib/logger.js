import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/**
 * @typedef {object} Logger
 * @property {(...args: any[]) => void} lognotice
 * @property {(...args: any[]) => void} logerror
 * @property {(...args: any[]) => void} logwarn
 */

/** @type {Logger} */
let logger
try {
  logger = require('../logger')
} catch {
  logger = {
    lognotice: console.log,
    logerror: console.error,
    logwarn: console.error,
  }
}

export default logger
