/**
 * @typedef {object} Logger
 * @property {(...args: any[]) => void} lognotice
 * @property {(...args: any[]) => void} logerror
 * @property {(...args: any[]) => void} logwarn
 */

/** @type {Logger} */
export default {
  lognotice: (...args) => console.log(...args),
  logerror: (...args) => console.error(...args),
  logwarn: (...args) => console.error(...args),
}
