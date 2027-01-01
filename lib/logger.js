/**
 * @typedef {object} Logger
 * @property {(...args: any[]) => void} lognotice
 * @property {(...args: any[]) => void} logerror
 * @property {(...args: any[]) => void} logwarn
 */

/** @type {Logger} */
let backend = {
  lognotice: console.log,
  logerror: console.error,
  logwarn: console.error,
}

/** @param {Logger} logger replaces the console, for the whole process */
export function set_logger(logger) {
  backend = logger
}

/** @type {Logger} */
export default {
  lognotice: (...args) => backend.lognotice(...args),
  logerror: (...args) => backend.logerror(...args),
  logwarn: (...args) => backend.logwarn(...args),
}
